import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { DownloadSimple, Printer, WhatsappLogo } from '@phosphor-icons/react';
import { Alert, Button, CopyField, Modal, Skeleton, useToast } from '../ui';
import { useApi } from '../../lib/hooks';
import type { PublicSchool } from './PublicShell';

/** One link and one QR code for families: copy, WhatsApp, download, or print as an A4 poster. */
export function SharePanel({ url, slug, year, open, onClose }: { url: string; slug: string; year: number; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const info = useApi<{ school: PublicSchool }>(`/public/admissions/${encodeURIComponent(slug)}`);
  const [png, setPng] = useState<string | null>(null);
  const school = info.data?.school;
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 2, width: 1000, errorCorrectionLevel: 'M', color: { dark: '#101B2D', light: '#FFFFFF' } }).then(setPng).catch(() => setPng(null));
  }, [url]);

  const text = `${school ? `${school.name}: apply` : 'Apply'} for ${year} here: ${url}`;
  const print = () => {
    if (!school || !png) return;
    if (!printPoster(school, year, url, png)) toast('Allow pop-ups for this site, then try again', 'bad');
  };
  return (
    <Modal open onClose={onClose} title="Share with families">
      <div className="space-y-5">
        {!open && <Alert tone="warn">Online applications are closed. Open them in Settings before you share.</Alert>}
        {info.error && <Alert tone="bad">{info.error.message}</Alert>}
        <div className="flex flex-col items-center">
          {png ? <img src={png} alt="QR code that opens the application form" className="h-48 w-48 rounded-2xl border border-surface-line" /> : <Skeleton className="h-48 w-48" />}
          <p className="body-6 mt-2 text-ink-soft">Scan to apply</p>
        </div>
        <CopyField value={url} />
        <div className="grid gap-2 sm:grid-cols-3">
          <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-3 text-sm font-semibold hover:bg-surface-sunken"><WhatsappLogo className="h-5 w-5 text-growth" /> WhatsApp</a>
          <a href={png ?? undefined} download={`apply-${slug}.png`} aria-disabled={!png} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-3 text-sm font-semibold hover:bg-surface-sunken"><DownloadSimple className="h-5 w-5" /> QR code</a>
          <Button className="!h-11" onClick={print} disabled={!school || !png}><Printer className="h-5 w-5" /> Poster</Button>
        </div>
      </div>
    </Modal>
  );
}

function printPoster(school: PublicSchool, year: number, url: string, png: string) {
  const w = window.open('', '_blank', 'width=800,height=1000');
  if (!w) return false;
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const color = /^#[0-9a-f]{3,8}$/i.test(school.primaryColor) ? school.primaryColor : '#101B2D';
  const logo = school.logoUrl ? `<img class="logo" src="${esc(new URL(school.logoUrl, window.location.href).href)}" alt="">` : '';
  w.document.write(`<!doctype html><html><head><title>${esc(`${school.name}: scan to apply`)}</title><style>
    @page{size:A4;margin:0}*{box-sizing:border-box}
    body{margin:0;font-family:Manrope,'Segoe UI',Helvetica,Arial,sans-serif;color:#101b2d;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .page{height:296mm;display:flex;flex-direction:column;align-items:center;text-align:center;padding:18mm 18mm 14mm;border-top:10mm solid ${color}}
    .logo{height:30mm;max-width:80mm;object-fit:contain;margin-bottom:6mm}
    .name{font-size:26pt;font-weight:700;line-height:1.2}.motto{font-size:13pt;color:#475569;margin-top:2mm}
    .big{font-size:44pt;font-weight:800;margin-top:auto;line-height:1.1}.sub{font-size:17pt;color:#475569;margin-top:3mm}
    .qr{width:100mm;height:100mm;margin:8mm 0 auto}.url{font-size:13pt;font-weight:600;word-break:break-all}.phone{font-size:13pt;color:#475569;margin-top:2mm}
  </style></head><body><div class="page">${logo}<div class="name">${esc(school.name)}</div>${school.motto ? `<div class="motto">${esc(school.motto)}</div>` : ''}
    <div class="big">Scan to apply</div><div class="sub">Admissions ${year}. Point your phone camera at the code.</div>
    <img class="qr" src="${png}" alt=""><div class="url">${esc(url)}</div>${school.phone ? `<div class="phone">Questions? Call ${esc(school.phone)}</div>` : ''}</div></body></html>`);
  w.document.close();
  // Print once the pictures are in, or after 3 seconds if the logo never loads.
  const pics = Array.from(w.document.images).map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = () => r(null); })));
  void Promise.race([Promise.all(pics), new Promise((r) => setTimeout(r, 3000))]).then(() => {
    w.focus();
    w.print();
  });
  return true;
}
