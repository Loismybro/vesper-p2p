import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
} from 'lucide-react';
import { LobbyView } from './components/lobby/LobbyView';
import { RoomShell } from './components/layout/RoomShell';
import { SwipeToast } from './components/reactbits';
import { useVesperRoom } from './hooks/useVesperRoom';
import type { VesperToast } from './types/vesper';

const ACTIVE_ROOM_SESSION_KEY = 'vesper:active-room';
const DEFAULT_DOCUMENT_TITLE = 'Vesper — P2P Chat & Watch Party';

function readInitialRoomCodeFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const raw = new URLSearchParams(window.location.search).get('room') ?? '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function syncRoomUrlAndSession(roomCode: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (roomCode) {
      window.sessionStorage?.setItem(ACTIVE_ROOM_SESSION_KEY, roomCode);
    } else {
      window.sessionStorage?.removeItem(ACTIVE_ROOM_SESSION_KEY);
    }
  } catch {
    // Ignore storage restrictions in strict private browsing
  }

  if (window.history?.replaceState) {
    const url = new URL(window.location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState(null, '', url.toString());
  }
}

function getToastTheme(variant: VesperToast['variant']) {
  switch (variant) {
    case 'success':
      return {
        background: 'rgba(13, 24, 22, 0.94)',
        color: '#ecfdf5',
        fuseColor: '#10b981',
        icon: <CheckCircle2 className="text-emerald-400" />,
      };
    case 'warning':
      return {
        background: 'rgba(26, 20, 12, 0.94)',
        color: '#fef3c7',
        fuseColor: '#f59e0b',
        icon: <AlertTriangle className="text-amber-400" />,
      };
    case 'error':
      return {
        background: 'rgba(28, 14, 20, 0.94)',
        color: '#ffe4e6',
        fuseColor: '#f43f5e',
        icon: <AlertCircle className="text-rose-400" />,
      };
    case 'info':
    default:
      return {
        background: 'rgba(15, 18, 32, 0.94)',
        color: '#f4f5fb',
        fuseColor: '#22d3ee',
        icon: <Info className="text-cyan-300" />,
      };
  }
}

export default function App() {
  const vesper = useVesperRoom();
  const [lobbyError, setLobbyError] = useState<string | null>(null);

  // Re-evaluate URL ?room=XXXXXX whenever we return to the lobby
  const initialRoomCode = useMemo(() => {
    if (vesper.inRoom) return '';
    return readInitialRoomCodeFromUrl();
  }, [vesper.inRoom]);

  // Keep URL ?room=XXXXXX & sessionStorage aligned with active room state
  useEffect(() => {
    if (vesper.inRoom && vesper.roomCode) {
      syncRoomUrlAndSession(vesper.roomCode);
    }
  }, [vesper.inRoom, vesper.roomCode]);

  // Reset document.title cleanly when back in lobby
  useEffect(() => {
    if (!vesper.inRoom && typeof document !== 'undefined') {
      document.title = DEFAULT_DOCUMENT_TITLE;
    }
  }, [vesper.inRoom]);

  const handleCreateRoom = useCallback(
    async (options?: { label?: string }) => {
      setLobbyError(null);
      vesper.clearError();
      try {
        const createdCode = await vesper.createRoom(options);
        syncRoomUrlAndSession(createdCode);
      } catch (err) {
        setLobbyError(
          err instanceof Error ? err.message : 'Unable to create room.'
        );
      }
    },
    [vesper]
  );

  const handleJoinRoom = useCallback(
    async (roomCode: string) => {
      setLobbyError(null);
      vesper.clearError();
      try {
        await vesper.joinRoom(roomCode);
        syncRoomUrlAndSession(roomCode);
      } catch (err) {
        setLobbyError(
          err instanceof Error ? err.message : 'Unable to join room.'
        );
      }
    },
    [vesper]
  );

  const handleClearLobbyError = useCallback(() => {
    setLobbyError(null);
    vesper.clearError();
  }, [vesper]);

  return (
    <>
      {!vesper.inRoom ? (
        <LobbyView
          displayName={vesper.profile.displayName}
          avatarColor={vesper.profile.avatarColor}
          onChangeDisplayName={(displayName) =>
            vesper.updateProfile({ displayName })
          }
          onChangeAvatarColor={(avatarColor) =>
            vesper.updateProfile({ avatarColor })
          }
          initialRoomCode={initialRoomCode}
          recentRooms={vesper.recentRooms}
          connectionStatus={vesper.serverStatus}
          errorMessage={lobbyError || vesper.lastError}
          onClearError={handleClearLobbyError}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onDeleteRecentRoom={vesper.deleteRecentRoom}
          onImportBackup={vesper.importChatBackup}
        />
      ) : (
        <RoomShell vesper={vesper} />
      )}

      {/* Global SwipeToast Stack */}
      {vesper.toasts.length > 0 && (
        <div
          className="pointer-events-none fixed right-4 bottom-[calc(16px+env(safe-area-inset-bottom,0px))] z-[120] flex max-w-[calc(100vw-32px)] flex-col items-end gap-2 sm:right-6 sm:bottom-[calc(24px+env(safe-area-inset-bottom,0px))]"
          aria-live="polite"
        >
          {vesper.toasts.map((toast) => {
            const theme = getToastTheme(toast.variant);
            return (
              <SwipeToast
                key={toast.id}
                inline
                open
                title={toast.title}
                description={toast.description}
                icon={theme.icon}
                background={theme.background}
                color={theme.color}
                fuseColor={theme.fuseColor}
                duration={4200}
                closeButton
                className="pointer-events-auto rounded-xl border border-white/12 shadow-[0_16px_42px_rgba(0,0,0,0.65)] backdrop-blur-xl"
                onClose={() => vesper.dismissToast(toast.id)}
              />
            );
          })}
        </div>
      )}
    </>
  );
}
