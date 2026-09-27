'use client';

import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/** The quiet zone the QR spec requires around the symbol, in modules. Scanners fail without it. */
const QUIET_ZONE = 4;

/**
 * A QR code drawn locally as an SVG.
 *
 * <h2>Encoded in the browser, never by an image service</h2>
 * The value is an `otpauth://` URI whose `secret` parameter is the second factor itself. Rendering it with a
 * remote QR API would hand that seed to a third party, so the encoder is bundled (`qrcode-generator`, zero
 * dependencies) and nothing leaves the page.
 *
 * <h2>Byte mode, ASCII input</h2>
 * The encoder's default byte conversion keeps only the low 8 bits of each character. The server percent-encodes
 * the issuer and account name, so the URI is pure ASCII and survives that unchanged.
 *
 * Dark modules on a white field regardless of theme: most scanners do not read an inverted code.
 */
export function QrCode({
  value,
  label,
  size = 192,
}: {
  value: string;
  label: string;
  size?: number;
}) {
  const { path, dimension } = useMemo(() => {
    // Type 0 picks the smallest version that fits; M recovers from ~15% damage, the usual choice for screens.
    const code = qrcode(0, 'M');
    code.addData(value, 'Byte');
    code.make();
    const count = code.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (code.isDark(row, col)) {
          d += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
        }
      }
    }
    return { path: d, dimension: count + QUIET_ZONE * 2 };
  }, [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${dimension} ${dimension}`}
      shapeRendering="crispEdges"
      className="rounded-md"
      data-testid="totp-qr"
    >
      <rect width={dimension} height={dimension} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
