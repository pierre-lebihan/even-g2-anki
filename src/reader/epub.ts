import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { paginate } from './paginate';

export type Book = { title: string; pages: string[] };

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_SPINE_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const BODY_BOX = { width: 524, height: 174 }; // Shared G2 text container minus its padding.
const FONT_OBFUSCATION = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'blockquote', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'hr']);
const IGNORED = new Set(['head', 'script', 'style', 'svg', 'iframe', 'object', 'template', 'audio', 'video', 'rt', 'rp']);

function xml(text: string, label: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error(`EPUB illisible (${label}).`);
  return doc;
}

function readBlocks(source: string): { text: string }[] {
  const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  let root: Node = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!root) {
    // The fallback stays in a template so scripts and remote resources remain inert.
    const template = document.createElement('template');
    template.innerHTML = source;
    root = template.content;
  }

  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      parts.push((node.textContent ?? '').replace(/\s+/gu, ' '));
      return;
    }
    const tag = node instanceof Element ? node.localName.toLowerCase() : '';
    if (IGNORED.has(tag)) return;
    if (tag === 'br' || BLOCKS.has(tag)) parts.push('\n');
    for (const child of node.childNodes) walk(child);
    if (BLOCKS.has(tag)) parts.push('\n');
  };
  walk(root);
  return parts.join('').split(/\n+/).map((text) => ({
    text: text.replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '').trim(),
  })).filter((block) => block.text);
}

export async function importEpub(file: File): Promise<Book> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error('Cet EPUB dépasse 64 Mo.');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = new Map((await zip.getEntries()).map((entry) => [entry.filename, entry]));
    let spineBytes = 0;
    const read = async (path: string): Promise<string> => {
      const entry = entries.get(path);
      if (!entry || entry.directory) throw new Error('EPUB incomplet.');
      if (entry.encrypted) throw new Error('Cet EPUB est protégé par DRM.');
      spineBytes += entry.uncompressedSize;
      if (entry.uncompressedSize > MAX_ENTRY_BYTES || spineBytes > MAX_SPINE_BYTES) {
        throw new Error('Le texte de cet EPUB dépasse la taille prise en charge.');
      }
      return entry.getData(new TextWriter(), { checkSignature: true });
    };

    if (entries.has('META-INF/encryption.xml')) {
      const encryption = xml(await read('META-INF/encryption.xml'), 'chiffrement');
      const methods = Array.from(encryption.getElementsByTagNameNS('*', 'EncryptionMethod'));
      if (methods.some((method) => !FONT_OBFUSCATION.has(method.getAttribute('Algorithm') ?? ''))) {
        throw new Error('Cet EPUB est protégé par DRM.');
      }
    }

    const container = xml(await read('META-INF/container.xml'), 'conteneur');
    const packagePath = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
    if (!packagePath) throw new Error('EPUB incomplet.');
    const opf = xml(await read(packagePath), 'sommaire');
    const base = new URL(packagePath.split('/').map(encodeURIComponent).join('/'), 'epub:///');
    const chapterById = new Map<string, string>();
    for (const item of opf.getElementsByTagNameNS('*', 'item')) {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      const mediaType = item.getAttribute('media-type');
      const isNavigation = item.getAttribute('properties')?.split(/\s+/).includes('nav');
      if (!id || !href || isNavigation || !['application/xhtml+xml', 'text/html'].includes(mediaType ?? '')) continue;
      const url = new URL(href, base);
      if (url.protocol === 'epub:' && !url.host) chapterById.set(id, decodeURIComponent(url.pathname.slice(1)));
    }

    const pages: string[] = [];
    for (const ref of opf.getElementsByTagNameNS('*', 'itemref')) {
      const path = chapterById.get(ref.getAttribute('idref') ?? '');
      if (path && ref.getAttribute('linear') !== 'no') {
        for (const page of paginate(readBlocks(await read(path)), BODY_BOX)) pages.push(page.text);
      }
    }
    if (pages.length === 0) throw new Error('Cet EPUB ne contient pas de texte lisible.');
    const title = opf.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || file.name.replace(/\.epub$/i, '');
    return { title, pages };
  } finally {
    await zip.close();
  }
}
