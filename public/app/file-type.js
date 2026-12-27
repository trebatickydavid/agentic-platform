// file-type.js – attachment icon by file type. Since 2026-12-05 a monochrome logo of the type (file-logos.js) instead of the colored sheet
// with the extension (2026-11-19). Twin: public/app/file-type.js and public/mobile/file-type.js (the gateway sends only public/mobile/ to mobile),
// when changing edit both. CSS: .tpS in style.css of both apps.

import { fileLogo } from './file-logos.js';

export function fileExtension(title) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(title || ''));
  return m ? m[1].toLowerCase() : '';
}

export function fileIcon(title) {
  return `<span class="tpS" aria-hidden="true">${fileLogo(title)}</span>`;
}
