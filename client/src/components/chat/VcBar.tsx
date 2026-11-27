import React, { useEffect, useState } from 'react';
import {
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Radio,
  Volume1,
  Volume2,
} from 'lucide-react';
import type { PeerState } from '../../types/protocol';
import { ElasticSlider, SpecularButton } from '../reactbits';

export interface VcBarPeerSpeaking {
  speaking: boolean;
  level: number;
}

export interface VcBarProps {
  joined: boolean;
  micMuted: boolean;
  deafened: boolean;
  pushToTalk: boolean;
  pushToTalkActive?: boolean;
  speaking: boolean;
  localLevel: number;
  friendVolume: number;
  peers: PeerState[];
  peerSpeaking: Record<string, VcBarPeerSpeaking>;
  selfName: string;
  selfColor?: string;
  vcError?: string | null;
  onJoinVc: () => void | Promise<void>;
  onLeaveVc: () => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onTogglePushToTalk: () => void;
  onPushToTalkHold?: (pressed: boolean) => void;
  onChangeFriendVolume: (volume: number) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function isTypingElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (el as HTMLElement).isContentEditable === true;
}

export function VcBar({
  joined,
  micMuted,
  deafened,
  pushToTalk,
  pushToTalkActive = false,
  speaking,
  localLevel,
  friendVolume,
  peers,
  peerSpeaking,
  selfName,
  selfColor = '#8b5cf6',
  vcError,
  onJoinVc,
  onLeaveVc,
  onToggleMute,
  onToggleDeafen,
  onTogglePushToTalk,
  onPushToTalkHold,
  onChangeFriendVolume,
}: VcBarProps) {
  const [joining, setJoining] = useState(false);
  const [localPttHeld, setLocalPttHeld] = useState(false);

  const pttEngaged = pushToTalkActive || localPttHeld;
  const clampedVol = Math.min(1, Math.max(0, friendVolume));
  const activePeersInVc = peers.filter(
    (p) => p.media.audioEnabled || p.media.speaking || peerSpeaking[p.peerId]?.speaking
  );

  useEffect(() => {
    if (!joined || !pushToTalk) {
      setLocalPttHeld(false);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isTypingElement(document.activeElement)) {
        return;
      }
      e.preventDefault();
      setLocalPttHeld(true);
      onPushToTalkHold?.(true);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      setLocalPttHeld(false);
      onPushToTalkHold?.(false);
    };

    const handleBlur = () => {
      setLocalPttHeld(false);
      onPushToTalkHold?.(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [joined, pushToTalk, onPushToTalkHold]);

  const handleJoinClick = async () => {
    if (joining) return;
    setJoining(true);
    try {
      await onJoinVc();
    } finally {
      setJoining(false);
    }
  };

  if (!joined) {
    return (
      <div className="vesper-glass rounded-2xl px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/25">
              <Headphones className="h-4 w-4" />
              {activePeersInVc.length > 0 && (
                <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#10b981] animate-pulse" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold tracking-wide text-white">
                  Audio Voice Chat
                </span>
                {activePeersInVc.length > 0 && (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-400/25">
                    {activePeersInVc.map((p) => p.displayName).join(', ')} in VC
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-slate-400">
                {activePeersInVc.length > 0
                  ? 'Tap Join VC to talk together while chatting or watching'
                  : 'Low-latency P2P audio · No camera needed'}
              </p>
            </div>
          </div>

          <SpecularButton
            size="sm"
            radius={12}
            tint="#10b981"
            tintOpacity={0.22}
            textColor="#ecfdf5"
            lineColor="#34d399"
            baseColor="#065f46"
            onClick={handleJoinClick}
            disabled={joining}
            className="!px-3.5 !py-2 !text-xs font-semibold"
          >
            <PhoneCall className="h-3.5 w-3.5 text-emerald-300" />
            <span>{joining ? 'Joining…' : 'Join VC'}</span>
          </SpecularButton>
        </div>

        {vcError && (
          <div className="mt-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            {vcError}
          </div>
        )}
      </div>
    );
  }

  const selfPulseScale = 1 + Math.min(0.45, Math.max(0, localLevel) * 0.65);

  return (
    <div className="vesper-glass rounded-2xl border-emerald-400/20 bg-[#0d121d]/80 px-3.5 py-2.5 shadow-[0_12px_36px_-18px_rgba(16,185,129,0.45)] sm:px-4">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        {/* Participants with live speaking pulse rings */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* Self chip */}
          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] py-1 pr-2.5 pl-1.5">
            <div className="relative flex h-7 w-7 items-center justify-center">
              {speaking && !micMuted && !deafened && (
                <span
                  className="pointer-events-none absolute inset-0 rounded-full bg-emerald-400/35 ring-2 ring-emerald-400 transition-transform duration-75"
                  style={{ transform: `scale(${selfPulseScale})` }}
                />
              )}
              <span
                className="relative flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white shadow-inner"
                style={{ backgroundColor: selfColor }}
              >
                {getInitials(selfName)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="max-w-[84px] truncate text-xs font-medium text-white">
                {selfName || 'You'}
              </span>
              <span className="text-[10px] text-emerald-300/90">
                {deafened
                  ? 'Deafened'
                  : micMuted
                    ? 'Muted'
                    : pushToTalk
                      ? pttEngaged
                        ? 'Talking'
                        : 'PTT'
                      : speaking
                        ? 'Speaking'
                        : 'Live'}
              </span>
            </div>
          </div>

          {/* Remote peers */}
          {peers.map((peer) => {
            const pSpeak = peerSpeaking[peer.peerId];
            const isPeerSpeaking = Boolean(pSpeak?.speaking ?? peer.media.speaking);
            const peerLevel = pSpeak?.level ?? (isPeerSpeaking ? 0.5 : 0);
            const peerScale = 1 + Math.min(0.45, Math.max(0, peerLevel) * 0.65);

            return (
              <div
                key={peer.peerId}
                className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] py-1 pr-2.5 pl-1.5"
              >
                <div className="relative flex h-7 w-7 items-center justify-center">
                  {isPeerSpeaking && (
                    <span
                      className="pointer-events-none absolute inset-0 rounded-full bg-cyan-400/35 ring-2 ring-cyan-400 transition-transform duration-75"
                      style={{ transform: `scale(${peerScale})` }}
                    />
                  )}
                  <span
                    className="relative flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white"
                    style={{ backgroundColor: peer.avatarColor || '#22d3ee' }}
                  >
                    {getInitials(peer.displayName)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="max-w-[96px] truncate text-xs font-medium text-slate-100">
                    {peer.displayName}
                  </span>
                  {peer.media.deafened ? (
                    <HeadphoneOff className="h-3 w-3 text-rose-400" aria-label="Deafened" />
                  ) : !peer.media.audioEnabled ? (
                    <MicOff className="h-3 w-3 text-amber-300" aria-label="Mic muted" />
                  ) : isPeerSpeaking ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_#22d3ee]" />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/* Audio-only VC Controls + Friend VC Volume */}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleMute}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                micMuted
                  ? 'border-rose-400/40 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                  : 'border-white/10 bg-white/[0.06] text-slate-200 hover:bg-white/10'
              }`}
              title={micMuted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={micMuted}
            >
              {micMuted ? (
                <MicOff className="h-3.5 w-3.5 text-rose-300" />
              ) : (
                <Mic className="h-3.5 w-3.5 text-emerald-300" />
              )}
              <span>{micMuted ? 'Unmute' : 'Mute'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleDeafen}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                deafened
                  ? 'border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                  : 'border-white/10 bg-white/[0.06] text-slate-200 hover:bg-white/10'
              }`}
              title={deafened ? 'Undeafen audio' : 'Deafen all VC audio'}
              aria-pressed={deafened}
            >
              {deafened ? (
                <HeadphoneOff className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Headphones className="h-3.5 w-3.5 text-cyan-300" />
              )}
              <span className="hidden sm:inline">
                {deafened ? 'Deafened' : 'Deafen'}
              </span>
            </button>

            <button
              type="button"
              onClick={onTogglePushToTalk}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                pushToTalk
                  ? 'border-violet-400/45 bg-violet-500/25 text-violet-100 hover:bg-violet-500/35'
                  : 'border-white/10 bg-white/[0.06] text-slate-300 hover:bg-white/10'
              }`}
              title="Toggle Push-to-Talk mode"
              aria-pressed={pushToTalk}
            >
              <Radio className="h-3.5 w-3.5 text-violet-300" />
              <span>PTT</span>
            </button>

            {pushToTalk && (
              <button
                type="button"
                onPointerDown={() => {
                  setLocalPttHeld(true);
                  onPushToTalkHold?.(true);
                }}
                onPointerUp={() => {
                  setLocalPttHeld(false);
                  onPushToTalkHold?.(false);
                }}
                onPointerLeave={() => {
                  if (localPttHeld) {
                    setLocalPttHeld(false);
                    onPushToTalkHold?.(false);
                  }
                }}
                onPointerCancel={() => {
                  setLocalPttHeld(false);
                  onPushToTalkHold?.(false);
                }}
                className={`inline-flex h-8 touch-none select-none items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                  pttEngaged
                    ? 'border-emerald-300 bg-emerald-500 text-slate-950 shadow-[0_0_16px_rgba(16,185,129,0.55)]'
                    : 'border-violet-400/40 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25'
                }`}
              >
                <Mic className="h-3.5 w-3.5" />
                <span>{pttEngaged ? 'Transmitting…' : 'Hold / Space'}</span>
              </button>
            )}
          </div>

          {/* Friend VC Volume slider */}
          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1">
            <span className="hidden text-[11px] font-medium text-slate-400 xl:inline">
              Friend VC
            </span>
            <ElasticSlider
              value={Math.round(clampedVol * 100)}
              startingValue={0}
              maxValue={100}
              isStepped
              stepSize={2}
              onChange={(val) =>
                onChangeFriendVolume(Math.min(1, Math.max(0, val / 100)))
              }
              valuePosition="bubble"
              formatValue={(v) => `${Math.round(v)}%`}
              leftIcon={<Volume1 className="h-3.5 w-3.5" />}
              rightIcon={<Volume2 className="h-3.5 w-3.5" />}
              thickness={5}
              activeThickness={9}
              thumb
              trackColor="rgba(255,255,255,0.14)"
              rangeColor="#22d3ee"
              iconColor="#94a3b8"
              thumbColor="#f4f5fb"
              ariaLabel="Friend VC Volume"
              className="!w-28 sm:!w-32"
            />
          </div>

          <button
            type="button"
            onClick={onLeaveVc}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/15 px-2.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30"
            title="Leave Voice Chat"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Leave</span>
          </button>
        </div>
      </div>

      {vcError && (
        <div className="mt-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
          {vcError}
        </div>
      )}
    </div>
  );
}

export default VcBar;
