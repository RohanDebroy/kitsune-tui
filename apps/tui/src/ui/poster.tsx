/** Poster image with placeholder states. OpenTUI decodes/renders (incl. webp); this component owns loading lifecycle only. */

import { useEffect, useState, type ReactNode } from "react";
import type { ImageProtocolMode, ImageService } from "../services/images";

export interface PosterProps {
  service: ImageService;
  url: string | null;
  width: number;
  height: number;
  /** From protocolForMode(); null = images off (placeholder only, no fetch, no <image>). */
  protocol: ImageProtocolMode;
  fit?: "cover" | "fit" | "fill";
  /** Placeholder text when missing/failed/off. Default "No poster". */
  label?: string;
}

export function Poster(props: PosterProps): ReactNode {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [failed, setFailed] = useState(false);
  const { url, protocol, service } = props;

  useEffect(() => {
    setBytes(null);
    setFailed(false);
    if (!url || protocol === null) return;
    let cancelled = false;
    void service
      .ensure(url)
      .then((b) => {
        if (cancelled) return;
        if (b) setBytes(b);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [url, protocol, service]);

  if (protocol !== null && bytes && !failed) {
    return (
      <image
        source={bytes}
        fit={props.fit ?? "cover"}
        protocol={protocol}
        style={{ width: props.width, height: props.height }}
        onError={() => setFailed(true)}
      />
    );
  }

  const showLabel = failed || !url || protocol === null;
  return (
    <box width={props.width} height={props.height} justifyContent="center" alignItems="center">
      <text>{showLabel ? (props.label ?? "No poster") : "▒▒▒"}</text>
    </box>
  );
}
