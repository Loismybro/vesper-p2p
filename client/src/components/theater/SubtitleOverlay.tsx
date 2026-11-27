import React, { useMemo, useState } from 'react';
import { Captions, CaptionsOff } from 'lucide-react';
import type { SubtitleCue, SubtitleTrackMeta } from '../../types/protocol';

export type SubtitleSize = 'sm' | 'md' | 'lg';

export interface SubtitleOverlayProps {
  /** Parsed cues from a local .srt/.vtt file or synced from host */
  cues?: SubtitleCue[];
  /** Current playback timestamp in seconds */
  currentTimeSec?: number;
  /** Live single-cue fallback text broadcast by host */
  activeCueText?: string | null;
  /** Optional metadata for the active subtitle track */
  trackMeta?: SubtitleTrackMeta | null;
  /** Controlled enabled state */
  enabled?: boolean;
  /** Callback when user toggles subtitles on/off */
  onToggleEnabled?: (enabled: boolean) => void;
  /** Controlled font size */
  size?: SubtitleSize;
  /** Callback when user switches S / M / L size */
  onChangeSize?: (size: SubtitleSize) => void;
  /** Show inline CC + S/M/L control pill inside overlay */
  showControls?: boolean;
  /** Lift subtitle position above visible player control bar */
  raised?: boolean;
  /** Compact styling for mini-player mode */
  compact?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<SubtitleSize, string> = {
  sm: 'text-xs sm:text-sm leading-snug px-3 py-1.5',
  md: 'text-sm sm:text-base md:text-lg leading-snug px-4 py-2',
  lg: 'text-base sm:text-xl md:text-2xl leading-snug px-5 py-2.5',
};

const COMPACT_SIZE_CLASSES: Record<SubtitleSize, string> = {
  sm: 'text-[10px] leading-tight px-2 py-0.5',
  md: 'text-[11px] leading-tight px-2 py-1',
  lg: 'text-xs leading-tight px-2.5 py-1',
};

/**
 * Parse an SRT or WebVTT timestamp token (`HH:MM:SS,mmm`, `HH:MM:SS.mmm`, or `MM:SS.mmm`)
 * into seconds. Returns null if malformed.
 */
function parseTimestampSec(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length < 2 || parts.length > 3) return null;

  let hours = 0;
  let minutes = 0;
  let seconds = 0;

  if (parts.length === 3) {
    hours = Number(parts[0]);
    minutes = Number(parts[1]);
    seconds = Number(parts[2]);
  } else {
    minutes = Number(parts[0]);
    seconds = Number(parts[1]);
  }

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    hours < 0 ||
    minutes < 0 ||
    seconds < 0
  ) {
    return null;
  }

  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Parse `.srt` or `.vtt` text into normalized `SubtitleTrackMeta` and `SubtitleCue[]`.
 * Handles BOM, CRLF, VTT NOTE/STYLE/REGION blocks, cue settings, and multi-line text.
 */
export function parseSubtitleFileText(
  rawText: string,
  fileName: string
): { track: SubtitleTrackMeta; cues: SubtitleCue[] } {
  const lower = fileName.toLowerCase();
  const format: 'vtt' | 'srt' = lower.endsWith('.vtt') ? 'vtt' : 'srt';
  const trackId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const normalized = rawText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);

    if (lines.length === 0) continue;

    const firstUpper = lines[0].trim().toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [startRaw, restRaw] = timingLine.split('-->');
    if (!startRaw || !restRaw) continue;

    // WebVTT allows cue settings after end timestamp (e.g. "00:05.000 align:start")
    const endToken = restRaw.trim().split(/\s+/)[0] ?? '';
    const startTimeSec = parseTimestampSec(startRaw);
    const endTimeSec = parseTimestampSec(endToken);

    if (
      startTimeSec === null ||
      endTimeSec === null ||
      endTimeSec <= startTimeSec
    ) {
      continue;
    }

    const textLines = lines.slice(timingLineIdx + 1);
    if (textLines.length === 0) continue;

    const text = textLines.join('\n').trim();
    if (!text) continue;

    const index = cues.length + 1;
    cues.push({
      id: `${trackId}-${index}`,
      trackId,
      index,
      startTimeSec,
      endTimeSec,
      text,
    });
  }

  cues.sort((a, b) => a.startTimeSec - b.startTimeSec || a.index - b.index);

  const cleanLabel = fileName.replace(/\.(srt|vtt)$/i, '') || 'Subtitles';
  return {
    track: {
      id: trackId,
      label: cleanLabel,
      language: 'und',
      format,
      cueCount: cues.length,
    },
    cues,
  };
}

/**
 * Render safe inline subtitle formatting (`<i>`, `<b>`, `<u>`) without dangerouslySetInnerHTML,
 * stripping ASS positioning tags like `{\an8}` and unsupported markup.
 */
function renderFormattedCueText(raw: string): React.ReactNode {
  const cleaned = raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?(?!i>|b>|u>|\/i>|\/b>|\/u>)[^>]+>/gi, '');

  const lines = cleaned.split('\n');
  return lines.map((line, lineIdx) => {
    const tokens = line.split(/(<\/?(?:i|b|u)>)/gi).filter(Boolean);
    let italic = false;
    let bold = false;
    let underline = false;

    const nodes = tokens.map((token, tokIdx) => {
      const lower = token.toLowerCase();
      if (lower === '<i>') {
        italic = true;
        return null;
      }
      if (lower === '</i>') {
        italic = false;
        return null;
      }
      if (lower === '<b>') {
        bold = true;
        return null;
      }
      if (lower === '</b>') {
        bold = false;
        return null;
      }
      if (lower === '<u>') {
        underline = true;
        return null;
      }
      if (lower === '</u>') {
        underline = false;
        return null;
      }

      const cls = [
        italic ? 'italic' : '',
        bold ? 'font-bold' : '',
        underline ? 'underline underline-offset-2' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return cls ? (
        <span key={tokIdx} className={cls}>
          {token}
        </span>
      ) : (
        <React.Fragment key={tokIdx}>{token}</React.Fragment>
      );
    });

    return (
      <React.Fragment key={lineIdx}>
        {lineIdx > 0 && <br />}
        {nodes}
      </React.Fragment>
    );
  });
}

function findActiveCueText(cues: SubtitleCue[], timeSec: number): string {
  if (cues.length === 0 || !Number.isFinite(timeSec)) return '';
  const tolerance = 0.04;
  const active: string[] = [];

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startTimeSec - tolerance > timeSec) break;
    if (timeSec <= cue.endTimeSec + tolerance) {
      active.push(cue.text);
      if (active.length >= 2) break;
    }
  }
  return active.join('\n');
}

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({
  cues = [],
  currentTimeSec = 0,
  activeCueText,
  trackMeta,
  enabled,
  onToggleEnabled,
  size,
  onChangeSize,
  showControls = true,
  raised = false,
  compact = false,
  className = '',
}) => {
  const [internalEnabled, setInternalEnabled] = useState(true);
  const [internalSize, setInternalSize] = useState<SubtitleSize>('md');

  const isEnabled = enabled ?? internalEnabled;
  const currentSize = size ?? internalSize;

  const setEnabled = (next: boolean) => {
    if (enabled === undefined) setInternalEnabled(next);
    onToggleEnabled?.(next);
  };

  const setSize = (next: SubtitleSize) => {
    if (size === undefined) setInternalSize(next);
    onChangeSize?.(next);
  };

  const resolvedText = useMemo(() => {
    if (!isEnabled) return '';
    if (cues.length > 0) {
      return findActiveCueText(cues, currentTimeSec);
    }
    return activeCueText?.trim() ?? '';
  }, [isEnabled, cues, currentTimeSec, activeCueText]);

  const hasSubtitleSource =
    cues.length > 0 || Boolean(trackMeta) || Boolean(activeCueText);

  if (!hasSubtitleSource && !showControls) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-2 px-3 sm:px-6 transition-all duration-200 ${
        compact
          ? 'bottom-2'
          : raised
            ? 'bottom-24 sm:bottom-24'
            : 'bottom-4 sm:bottom-7'
      } ${className}`}
    >
      {isEnabled && resolvedText && (
        <div
          role="region"
          aria-live="polite"
          aria-label="Subtitles"
          className={`max-w-[min(92%,46rem)] rounded-xl border border-white/12 bg-black/75 text-center font-medium text-white shadow-[0_8px_30px_rgba(0,0,0,0.75)] backdrop-blur-md [text-shadow:0_1px_4px_rgba(0,0,0,0.95)] ${
            compact ? COMPACT_SIZE_CLASSES[currentSize] : SIZE_CLASSES[currentSize]
          }`}
        >
          {renderFormattedCueText(resolvedText)}
        </div>
      )}

      {showControls && hasSubtitleSource && !compact && (
        <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#0b0d16]/80 px-2 py-1 text-[11px] text-slate-200 shadow-lg backdrop-blur-md">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setEnabled(!isEnabled);
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors cursor-pointer ${
              isEnabled
                ? 'bg-violet-500/25 text-violet-200 border border-violet-400/35'
                : 'text-slate-400 hover:text-white'
            }`}
            title={isEnabled ? 'Turn subtitles off' : 'Turn subtitles on'}
            aria-pressed={isEnabled}
          >
            {isEnabled ? (
              <Captions className="h-3.5 w-3.5" />
            ) : (
              <CaptionsOff className="h-3.5 w-3.5" />
            )}
            <span>{isEnabled ? 'CC On' : 'CC Off'}</span>
          </button>

          <span className="h-3 w-px bg-white/12" aria-hidden="true" />

          <div className="inline-flex items-center gap-0.5" role="group" aria-label="Subtitle size">
            {(['sm', 'md', 'lg'] as const).map((opt) => {
              const label = opt === 'sm' ? 'S' : opt === 'md' ? 'M' : 'L';
              const active = currentSize === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSize(opt);
                  }}
                  aria-pressed={active}
                  className={`h-5 w-5 rounded-full text-[10px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-cyan-400/25 text-cyan-200 border border-cyan-400/40'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default SubtitleOverlay;
