import { DocumentListDocument } from '@/types/documents';
import { PDFIcon, EPUBIcon, FileIcon } from '@openreader/ui/icons';
import { useEffect, useRef, useState } from 'react';
import { documentCoverVersion } from '@openreader/runtime-config/document-cover';
import {
  documentPreviewImageUrl,
  getDocumentPreviewStatus,
  subscribeDocumentPreviewEvents,
} from '@/lib/client/api/documents';

interface DocumentPreviewProps {
  doc: DocumentListDocument;
}

/**
 * A document's cover, made once by the worker when the document is added: a
 * PDF's first page, an EPUB's cover, a Markdown document's image, or a text
 * document's opening page. The image sits at one address per cover version, so
 * the browser keeps it across reloads; a cover still being made fails to load
 * as an image, and the tile follows the preview operation's events until it is
 * ready.
 */
const MAX_PREVIEW_RETRIES = 3;

export function DocumentPreview({ doc }: DocumentPreviewProps) {
  const version = documentCoverVersion({ type: doc.type, lastModified: Number(doc.lastModified) });
  const identity = `${doc.id}:${version}`;
  const baseSrc = documentPreviewImageUrl(doc.id, version);
  // Bumped to load the image again once a pending cover is ready.
  const [attempt, setAttempt] = useState(0);
  const src = attempt > 0 ? `${baseSrc}&r=${attempt}` : baseSrc;
  const [state, setState] = useState<{ identity: string; status: 'loading' | 'ready' | 'missing' }>({ identity, status: 'loading' });
  const [waiting, setWaiting] = useState<string | null>(null);
  const status = state.identity === identity ? state.status : 'loading';
  const retryCountRef = useRef<{ identity: string; count: number }>({ identity, count: 0 });

  if (state.identity !== identity) {
    setState({ identity, status: 'loading' });
    setAttempt(0);
  }

  useEffect(() => {
    if (waiting !== identity) return undefined;
    let cancelled = false;
    let closeEvents: (() => void) | null = null;
    const controller = new AbortController();
    const settle = (next: 'retry' | 'missing') => {
      if (cancelled) return;
      closeEvents?.();
      closeEvents = null;
      setWaiting(null);
      if (retryCountRef.current.identity !== identity) {
        retryCountRef.current = { identity, count: 0 };
      }
      if (next === 'retry' && retryCountRef.current.count < MAX_PREVIEW_RETRIES) {
        retryCountRef.current.count += 1;
        setAttempt((value) => value + 1);
      } else {
        setState({ identity, status: 'missing' });
      }
    };
    // The stream gives up when the operation finishes or is replaced while it
    // reconnects, so its end is checked once more before the cover is given up.
    const follow = (canReconnect: boolean) => getDocumentPreviewStatus(doc.id, { signal: controller.signal })
      .then((preview) => {
        if (cancelled) return;
        if (preview.kind === 'ready') return settle('retry');
        if (preview.status === 'failed' || !preview.opId) return settle('missing');
        closeEvents?.();
        closeEvents = subscribeDocumentPreviewEvents(doc.id, { opId: preview.opId }, {
          onSnapshot: (snapshot) => {
            if (snapshot.status === 'ready') settle('retry');
            else if (snapshot.status === 'failed') settle('missing');
          },
          onError: () => {
            if (canReconnect) void follow(false);
            else settle('missing');
          },
        });
      })
      .catch(() => settle('missing'));
    void follow(true);
    return () => {
      cancelled = true;
      closeEvents?.();
      controller.abort();
    };
  }, [doc.id, identity, waiting]);

  const gradientClass = doc.type === 'pdf'
    ? 'from-red-500/80 via-red-400/60 to-red-600/80'
    : doc.type === 'epub'
      ? 'from-blue-500/80 via-blue-400/60 to-blue-600/80'
      : 'from-violet-500/80 via-violet-400/60 to-violet-600/80';
  const Icon = doc.type === 'pdf' ? PDFIcon : doc.type === 'epub' ? EPUBIcon : FileIcon;

  // A picture of the document: its link or card names it, so it stays out of the page's outline.
  return (
    <div aria-hidden className="relative w-full aspect-3/4 overflow-hidden bg-surface">
      <div className={`absolute inset-0 bg-linear-to-br ${gradientClass}`} />
      {status !== 'ready' ? (
        <div className="relative z-10 flex flex-col items-center justify-center h-full gap-2 px-2 text-white">
          <Icon className="w-10 h-10 sm:w-12 sm:h-12 drop-shadow-md" />
        </div>
      ) : null}
      {status !== 'missing' ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${identity}:${attempt}`}
          ref={(img) => {
            // A cached image can finish decoding (or fail with 202) before React attaches handlers.
            if (!img?.complete || status !== 'loading') return;
            if (img.naturalWidth > 0) setState({ identity, status: 'ready' });
            else if (waiting !== identity) setWaiting(identity);
          }}
          src={src}
          alt=""
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-fast ${status === 'ready' ? 'opacity-100' : 'opacity-0'}`}
          draggable={false}
          loading="lazy"
          decoding="async"
          onLoad={() => setState({ identity, status: 'ready' })}
          onError={() => setWaiting(identity)}
        />
      ) : null}
    </div>
  );
}
