// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The wallet page (spec 6.4, docs/copy.md "Wallet"): the EU age verification
// app or an EUDI wallet, same-device by "Open wallet" and cross-device by QR
// code. A phone sees the link first, a desktop the QR code; the other is
// always below. The QR code is drawn on the server as inline SVG (spec 7.1:
// nothing from a third party, no script needed). The page polls like the
// waiting page and moves on when the result is in.

import type { MethodChoice, PageContext } from '@herodes/core';
import QRCode from 'qrcode';
import { COPY } from './copy.js';
import { Back, buttonClass, Heading, P } from './parts.js';

/** A phone or tablet, by its user agent (Client Hints first). Only chooses the order. */
export function isPhone(headers: {
  userAgent?: string | null;
  mobileHint?: string | null;
}): boolean {
  if (headers.mobileHint === '?1') return true;
  if (headers.mobileHint === '?0') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(headers.userAgent ?? '');
}

/** The QR code of `text` as SVG elements: one path of dark modules, quiet zone of 4. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const margin = 4;
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!qr.modules.get(y, x)) {
        x++;
        continue;
      }
      // One rectangle per horizontal run of dark modules.
      let run = 1;
      while (x + run < size && qr.modules.get(y, x + run)) run++;
      d += `M${x + margin} ${y + margin}h${run}v1h-${run}z`;
      x += run;
    }
  }
  const full = size + 2 * margin;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${full} ${full}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="mx-auto aspect-square w-full max-w-64 rounded-lg"
      data-qr=""
    >
      <rect width={full} height={full} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}

function OpenWallet({ url, kind }: { url: string; kind: 'primary' | 'secondary' }) {
  return (
    <a className={`${buttonClass(kind)} text-center`} href={url} rel="noreferrer">
      {COPY.wallet.open}
    </a>
  );
}

export function Wallet(props: {
  ctx: PageContext;
  product: string;
  method?: MethodChoice;
  wallet: { sameDevice: string; crossDevice: string };
  phone: boolean;
}) {
  const { ctx, product, wallet, phone } = props;
  const qr = <QrCode text={wallet.crossDevice} label={COPY.wallet.qrLabel} />;
  if (phone) {
    return (
      <>
        <Heading>{COPY.wallet.phoneHeading}</Heading>
        <OpenWallet url={wallet.sameDevice} kind="primary" />
        <P>{COPY.wallet.otherDevice}</P>
        <details>
          <summary className={buttonClass('link')}>{COPY.wallet.showQr}</summary>
          <div className="pt-3">{qr}</div>
        </details>
        <Back tenant={ctx.tenant} product={product} />
      </>
    );
  }
  return (
    <>
      <Heading>{COPY.wallet.desktopHeading}</Heading>
      {qr}
      <P>{COPY.wallet.thisDevice}</P>
      <OpenWallet url={wallet.sameDevice} kind="secondary" />
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}
