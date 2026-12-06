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
  // Bytes are tagged with the URL they belong to: after a url change the previous
  // title's bytes must never paint under the new url (Search preview reuses one
  // Poster instance across selections).
  const [loaded, setLoaded] = useState<{ url: string; bytes: Uint8Array } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const { url, protocol, service } = props;

  useEffect(() => {
    if (!url || protocol === null) return;
    let cancelled = false;
    void service
      .ensure(url)
      .then((b) => {
        if (cancelled) return;
        if (b) setLoaded({ url, bytes: b });
        else setFailedUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailedUrl(url);
      });
    return () => {
      cancelled = true;
    };
  }, [url, protocol, service]);

  const ready = protocol !== null && loaded !== null && loaded.url === url && failedUrl !== url;
  if (ready) {
    return (
      <image
        key={url ?? ""}
        source={loaded.bytes}
        fit={props.fit ?? "cover"}
        protocol={protocol}
        style={{ width: props.width, height: props.height }}
        onError={() => setFailedUrl(url)}
      />
    );
  }

  const showLabel = failedUrl === url || !url || protocol === null;
  return (
    <box width={props.width} height={props.height} justifyContent="center" alignItems="center">
      <text>{showLabel ? (props.label ?? "No poster") : "▒▒▒"}</text>
    </box>
  );
}
