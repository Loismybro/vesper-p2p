import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface LightboxImageItem {
  id: string;
  src: string;
  name?: string;
  senderName?: string;
  createdAt?: number;
  sizeBytes?: number;
}

export interface ImageLightboxProps {
  open: boolean;
  image: LightboxImageItem | null;
  images?: LightboxImageItem[];
  onClose: () => void;
  onSelectImage?: (image: LightboxImageItem) => void;
}

const ZOOM_STEPS = [1, 1.5, 2, 3];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(ms?: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function ImageLightbox({
  open,
  image,
  images,
  onClose,
  onSelectImage,
}: ImageLightboxProps) {
  const [zoomIndex, setZoomIndex] = useState(0);

  const list = images && images.length > 0 ? images : image ? [image] : [];
  const activeIndex = image
    ? list.findIndex((item) => item.id === image.id)
    : -1;
  const activeImage =
    activeIndex >= 0 ? list[activeIndex] : image ?? list[0] ?? null;

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex >= 0 && activeIndex < list.length - 1;
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  useEffect(() => {
    setZoomIndex(0);
  }, [activeImage?.id, open]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && hasPrev && onSelectImage) {
        e.preventDefault();
        onSelectImage(list[activeIndex - 1]);
      } else if (e.key === 'ArrowRight' && hasNext && onSelectImage) {
        e.preventDefault();
        onSelectImage(list[activeIndex + 1]);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoomIndex((i) => Math.max(0, i - 1));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, hasPrev, hasNext, activeIndex, list, onClose, onSelectImage]);

  if (!open || !activeImage) return null;

  const metaParts = [
    activeImage.senderName,
    formatTimestamp(activeImage.createdAt),
    formatBytes(activeImage.sizeBytes),
  ].filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#05060b]/92 backdrop-blur-2xl vesper-safe-area"
      role="dialog"
      aria-modal="true"
      aria-label={activeImage.name || 'Image preview'}
      onClick={onClose}
    >
      {/* Top toolbar */}
      <div
        className="flex items-center justify-between gap-3 border-b border-white/10 bg-[#0b0d16]/75 px-4 py-3 backdrop-blur-xl sm:px-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-white">
            {activeImage.name || 'Shared Photo'}
          </div>
          {metaParts.length > 0 && (
            <div className="truncate text-xs text-slate-400">
              {metaParts.join(' · ')}
              {list.length > 1 && activeIndex >= 0
                ? ` · ${activeIndex + 1} / ${list.length}`
                : ''}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
            disabled={zoomIndex === 0}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-[3.2rem] text-center font-mono text-xs text-slate-300">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() =>
              setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))
            }
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          {zoomIndex > 0 && (
            <button
              type="button"
              onClick={() => setZoomIndex(0)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 transition hover:bg-white/10"
              title="Reset zoom"
              aria-label="Reset zoom"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          <a
            href={activeImage.src}
            download={activeImage.name || 'vesper-image.png'}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-3 text-xs font-medium text-cyan-200 transition hover:bg-cyan-400/20"
            title="Download image"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Save</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 transition hover:bg-rose-500/20 hover:text-rose-200"
            title="Close preview"
            aria-label="Close preview"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main image stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-auto p-4 sm:p-8">
        {hasPrev && onSelectImage && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectImage(list[activeIndex - 1]);
            }}
            className="absolute left-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#0e1019]/80 text-white shadow-lg backdrop-blur-xl transition hover:scale-105 hover:bg-white/15 sm:left-6"
            aria-label="Previous image"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        <div
          className="relative flex max-h-full max-w-full items-center justify-center"
          onClick={(e) => {
            e.stopPropagation();
            setZoomIndex((prev) => (prev === 0 ? 2 : 0));
          }}
        >
          <img
            src={activeImage.src}
            alt={activeImage.name || 'Shared image'}
            className="max-h-[82dvh] max-w-[92vw] rounded-2xl object-contain shadow-[0_24px_80px_rgba(0,0,0,0.75)] ring-1 ring-white/10 transition-transform duration-200 ease-out select-none"
            style={{
              transform: `scale(${zoom})`,
              cursor: zoom > 1 ? 'zoom-out' : 'zoom-in',
            }}
            draggable={false}
          />
        </div>

        {hasNext && onSelectImage && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectImage(list[activeIndex + 1]);
            }}
            className="absolute right-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#0e1019]/80 text-white shadow-lg backdrop-blur-xl transition hover:scale-105 hover:bg-white/15 sm:right-6"
            aria-label="Next image"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}

export default ImageLightbox;
