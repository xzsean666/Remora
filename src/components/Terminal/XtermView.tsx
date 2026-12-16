import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { Channel } from "@tauri-apps/api/core";
import { RotateCcw, RefreshCw, X, Copy as CopyIcon, Search, ChevronUp, ChevronDown } from "lucide-react";
import { safeInvoke, formatErrorMessage } from "../../utils/tauriBridge";
import { connectServerWithTofu } from "../../utils/sshConnect";
import { TerminalSession, useTerminalStore, TMUX_SETUP_AND_ATTACH } from "../../stores/terminalStore";
import { useConnectionStore } from "../../stores/connectionStore";
import { useLayoutStore } from "../../stores/layoutStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { isWindowForeground, useWindowActivityStore } from "../../stores/windowActivityStore";
import { copyTextToClipboard } from "../../utils/clipboard";

/**
 * Searches for standard tmux startup / alternate screen sequences:
 * \x1b[?1049h (standard smcup), \x1b[?1047h, \x1b[?47h, or \x1b[H\x1b[2J (origin clear)
 * Returns the starting byte index of the sequence, or -1 if not found.
 */
function findTmuxStartMarker(data: Uint8Array): number {
  const patterns: number[][] = [
    [0x1b, 0x5b, 0x3f, 0x31, 0x30, 0x34, 0x39, 0x68], // \x1b[?1049h
    [0x1b, 0x5b, 0x3f, 0x31, 0x30, 0x34, 0x37, 0x68], // \x1b[?1047h
    [0x1b, 0x5b, 0x3f, 0x34, 0x37, 0x68],             // \x1b[?47h
    [0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x32, 0x4a],       // \x1b[H\x1b[2J
  ];

  for (const pat of patterns) {
    if (data.length < pat.length) continue;
    for (let i = 0; i <= data.length - pat.length; i++) {
      let match = true;
      for (let j = 0; j < pat.length; j++) {
        if (data[i + j] !== pat[j]) {
          match = false;
          break;
        }
      }
      if (match) return i;
    }
  }
  return -1;
}

/**
 * Detects whether a data chunk contains full-screen erase / clear screen escape sequences:
 * \x1b[2J, \x1b[3J, or \x1b[?1049h.
 * Used by the Atomic Frame Coalescing engine to prevent 1-frame blank flashes during TMUX redraws.
 */
function hasClearScreenMarker(data: Uint8Array): boolean {
  if (data.length < 4) return false;
  for (let i = 0; i <= data.length - 4; i++) {
    // Check for \x1b[2J (0x1b, 0x5b, 0x32, 0x4a) or \x1b[3J
    if (
      data[i] === 0x1b &&
      data[i + 1] === 0x5b &&
      (data[i + 2] === 0x32 || data[i + 2] === 0x33) &&
      data[i + 3] === 0x4a
    ) {
      return true;
    }
    // Check for \x1b[?1049h (switch to alternate screen, clears buffer)
    if (
      i <= data.length - 8 &&
      data[i] === 0x1b &&
      data[i + 1] === 0x5b &&
      data[i + 2] === 0x3f &&
      data[i + 3] === 0x31 &&
      data[i + 4] === 0x30 &&
      data[i + 5] === 0x34 &&
      data[i + 6] === 0x39 &&
      data[i + 7] === 0x68
    ) {
      return true;
    }
  }
  return false;
}

interface XtermViewProps {
  session: TerminalSession;
  isActive: boolean;
  splitRole?: "none" | "left" | "right";
}

export const XtermView: React.FC<XtermViewProps> = ({ session, isActive, splitRole = "none" }) => {
  const { isMobile, mobileTab } = useLayoutStore();
  const { terminalFontSize, terminalScrollback, terminalCursorStyle, terminalCursorBlink } = useSettingsStore();
  const isWindowFocused = useWindowActivityStore((s) => s.isWindowFocused);
  const isWindowMinimized = useWindowActivityStore((s) => s.isWindowMinimized);
  const isPageVisible = useWindowActivityStore((s) => s.isPageVisible);
  const shouldBlinkCursor =
    terminalCursorBlink &&
    isWindowFocused &&
    isWindowForeground({ isWindowMinimized, isPageVisible }) &&
    isActive &&
    (!isMobile || mobileTab === "terminal");
  const isMobileDevice =
    isMobile ||
    (typeof navigator !== "undefined" &&
      (/android|iphone|ipad|ipod/i.test(navigator.userAgent) ||
        navigator.maxTouchPoints > 1));
  const containerRef = useRef<HTMLDivElement>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const backendSessionIdRef = useRef<string | null>(null);
  const startSessionRef = useRef<(() => void) | null>(null);
  const activeChannelRef = useRef<Channel<number[] | Uint8Array> | null>(null);
  const lastReconnectCountRef = useRef<number>(session.reconnectCount || 0);
  const { updateSessionStatus, updateBackendSessionId, reconnectSession, removeSession } = useTerminalStore();

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const isTmuxSession = Boolean(session.tmuxSessionName);
  const [isAttachingTmux, setIsAttachingTmux] = useState(isTmuxSession);
  const isAttachingTmuxRef = useRef(isTmuxSession);
  const tmuxPreambleBufferRef = useRef<Uint8Array[]>([]);

  // Feedback toast for automatic copy-on-select / TMUX copy
  const [copyToast, setCopyToast] = useState(false);
  const copyToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerCopyFeedback = () => {
    if (copyToastTimerRef.current) clearTimeout(copyToastTimerRef.current);
    setCopyToast(true);
    copyToastTimerRef.current = setTimeout(() => {
      setCopyToast(false);
      copyToastTimerRef.current = null;
    }, 1200);
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const settingsSnap = useSettingsStore.getState();
    const activitySnap = useWindowActivityStore.getState();
    const initialBlink =
      settingsSnap.terminalCursorBlink &&
      activitySnap.isWindowFocused &&
      isWindowForeground(activitySnap) &&
      isActiveRef.current &&
      (!isMobile || mobileTab === "terminal");
    const term = new Terminal({
      cursorBlink: initialBlink,
      cursorStyle: settingsSnap.terminalCursorStyle,
      fontFamily: 'Consolas, Monaco, "Courier New", monospace',
      fontSize: settingsSnap.terminalFontSize,
      scrollback: settingsSnap.terminalScrollback,
      lineHeight: 1.2,
      allowProposedApi: true,
      theme: {
        background: "#181818",
        foreground: "#cccccc",
        cursor: "#ffffff",
        selectionBackground: "#264f78",
        black: "#000000",
        red: "#cd3131",
        green: "#0dbc79",
        yellow: "#e5e510",
        blue: "#2472c8",
        magenta: "#bc3fbc",
        cyan: "#11a8cd",
        white: "#e5e5e5",
        brightBlack: "#666666",
        brightRed: "#f14c4c",
        brightGreen: "#23d18b",
        brightYellow: "#f5f543",
        brightBlue: "#3b8eea",
        brightMagenta: "#d670d6",
        brightCyan: "#29b8db",
        brightWhite: "#e5e5e5",
      },
    });

    // Prevent IME Enter key (confirming phonetic letters) from emitting Carriage Return (\r)
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      if (event.isComposing && (event.key === "Enter" || event.keyCode === 13)) {
        return false;
      }
      return true;
    });

    // Register OSC 52 clipboard escape sequence handler
    // Format: \x1b]52;<selection>;<base64-payload>\x07 (or \x1b\\)
    // Allows remote TMUX (set-clipboard on) or remote CLI tools to copy directly into the local system clipboard!
    const osc52Disposable = term.parser.registerOscHandler(52, (data: string) => {
      const firstSemicolon = data.indexOf(";");
      if (firstSemicolon === -1) return true;
      const base64Payload = data.slice(firstSemicolon + 1);
      if (!base64Payload || base64Payload === "?") return true;

      try {
        const binary = atob(base64Payload);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const decodedText = new TextDecoder().decode(bytes);
        if (decodedText) {
          copyTextToClipboard(decodedText, { showToast: false }).then((ok) => {
            if (ok) triggerCopyFeedback();
          }).catch((err) => {
            console.warn("Failed to write OSC 52 text to clipboard:", err);
          });
        }
      } catch (e) {
        console.warn("Error parsing OSC 52 payload:", e);
      }
      return true;
    });

    // Intercept wheel events in alternate buffer when mouse tracking is not active.
    // By default, xterm synthesizes Up/Down arrow keystrokes (\x1b[A / \x1b[B), which cycles
    // prompt history in interactive AI chat CLIs (like agya). Suppressing it preserves normal terminal UX.
    term.attachCustomWheelEventHandler((_event: WheelEvent) => {
      if (term.buffer.active.type === "alternate" && term.modes.mouseTrackingMode === "none") {
        return false;
      }
      return true;
    });

    // Listen to shell prompt OSC title changes to track remote working directory in real-time
    // and automatically refresh workspace file tree when command finishes and returns to prompt.
    // Enhanced anti-flicker:
    // 1. Deduplicate consecutive identical titles (lastTitle);
    // 2. Only trigger refresh if title explicitly contains a valid prompt working directory path;
    // 3. Perform silent background refresh (silent: true) with a stable 1200ms debounce,
    //    completely eliminating UI Loader2 flickering and unnecessary SFTP floods.
    let lastTitle = "";
    let lastExtractedDir = "";
    let refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    term.onTitleChange((title) => {
      if (!title || title === lastTitle) return;
      lastTitle = title;

      const match = title.match(/:\s*(~?\/[^\x07\x1b\r\n]*)/);
      if (match && match[1]) {
        const extractedDir = match[1].trim();
        if (extractedDir !== lastExtractedDir) {
          lastExtractedDir = extractedDir;
          useTerminalStore.getState().updateSessionCurrentDir(session.id, extractedDir);
        }

        // Only schedule file tree sync if we have a valid prompt directory match
        if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = setTimeout(() => {
          const { rootPath, refreshPath } = useFileTreeStore.getState();
          if (rootPath) {
            // silent: true prevents Loader2 spinning and file tree flickering
            refreshPath(rootPath, true).catch(() => {});
          }
        }, 1200);
      }
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    searchAddonRef.current = searchAddon;
    term.open(containerRef.current);

    // Stop xterm internal mouse-tracking from capturing right-click (e.button === 2) when in TMUX or alternate screens.
    // When mouse tracking is enabled, xterm swallows right-click and sends SGR escape sequences to TMUX,
    // which triggers tmux's internal ASCII popup menu instead of the standard terminal right-click menu (paste/copy).
    // Intercepting button === 2 in capture phase allows the event to proceed directly to contextmenu and xterm's rightClickHandler.
    const containerEl = containerRef.current;
    const handleMouseCapture = (e: MouseEvent) => {
      if (e.button === 2) {
        e.stopImmediatePropagation();
      }
    };

    // Copy-on-Select: When user drags and selects text with the mouse, automatically copy it on mouseup
    const handleMouseUp = (e: MouseEvent) => {
      if (e.button !== 0) return;
      setTimeout(() => {
        if (term.hasSelection()) {
          const selection = term.getSelection();
          if (selection && selection.length > 0) {
            copyTextToClipboard(selection, { showToast: false }).then((ok) => {
              if (ok) triggerCopyFeedback();
            }).catch(() => {});
          }
        }
      }, 20);
    };

    // Mobile Touch Gesture Support for TMUX and Terminal Scrolling
    // xterm.js natively ignores touch events when mouse tracking is active (areMouseEventsActive === true),
    // which causes mobile users to be unable to scroll the terminal when attached to TMUX.
    // By capturing touch drag events on mobile and translating them to synthetic WheelEvents,
    // we seamlessly trigger TMUX's SGR mouse scrolling (WheelUpPane / WheelDownPane) or xterm's viewport scrolling,
    // complete with velocity-based momentum physics.
    let touchStartY = 0;
    let touchStartX = 0;
    let lastTouchY = 0;
    let lastTouchX = 0;
    let accumulatedDeltaY = 0;
    let isVerticalScrolling = false;
    let touchVelocity = 0;
    let lastTouchTime = 0;
    let momentumRafId: number | null = null;

    const dispatchSyntheticWheel = (deltaY: number, clientX: number, clientY: number) => {
      const target = term.element || containerRef.current;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const safeX = clientX > 0 ? clientX : rect.left + rect.width / 2;
      const safeY = clientY > 0 ? clientY : rect.top + rect.height / 2;

      const wheelEvent = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: safeX,
        clientY: safeY,
        deltaY,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      });
      target.dispatchEvent(wheelEvent);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (momentumRafId !== null) {
        cancelAnimationFrame(momentumRafId);
        momentumRafId = null;
      }
      const touch = e.touches[0];
      touchStartY = touch.clientY;
      touchStartX = touch.clientX;
      lastTouchY = touch.clientY;
      lastTouchX = touch.clientX;
      accumulatedDeltaY = 0;
      isVerticalScrolling = false;
      touchVelocity = 0;
      lastTouchTime = performance.now();
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const deltaX = touch.clientX - touchStartX;
      const deltaY = touch.clientY - touchStartY;

      if (!isVerticalScrolling) {
        // Detect vertical intent: moved > 6px and vertical distance dominates horizontal
        if (Math.abs(deltaY) > 6 && Math.abs(deltaY) > Math.abs(deltaX)) {
          isVerticalScrolling = true;
        } else if (Math.abs(deltaX) > 8) {
          // Horizontal swipe, let browser or tab bar handle it
          return;
        }
      }

      if (isVerticalScrolling) {
        if (e.cancelable) {
          e.preventDefault();
        }

        const currentY = touch.clientY;
        const moveY = currentY - lastTouchY;
        const now = performance.now();
        const dt = now - lastTouchTime;
        if (dt > 0) {
          // Exponential moving average filter for touch velocity (px/ms)
          touchVelocity = 0.7 * (moveY / dt) + 0.3 * touchVelocity;
        }
        lastTouchY = currentY;
        lastTouchX = touch.clientX;
        lastTouchTime = now;

        accumulatedDeltaY += moveY;
        const stepThreshold = 20; // 20px per terminal scroll step for smooth response

        while (Math.abs(accumulatedDeltaY) >= stepThreshold) {
          const isScrollUp = accumulatedDeltaY > 0;
          if (isScrollUp) {
            accumulatedDeltaY -= stepThreshold;
          } else {
            accumulatedDeltaY += stepThreshold;
          }

          // Dragging DOWN (moveY > 0): pulls content down -> scroll UP in history (deltaY = -100)
          // Dragging UP (moveY < 0): pushes content up -> scroll DOWN towards prompt (deltaY = 100)
          const wheelDelta = isScrollUp ? -100 : 100;
          dispatchSyntheticWheel(wheelDelta, touch.clientX, touch.clientY);
        }
      }
    };

    const handleTouchEnd = (_e: TouchEvent) => {
      if (!isVerticalScrolling) return;
      isVerticalScrolling = false;

      // Inertial momentum scrolling on quick flick
      if (Math.abs(touchVelocity) > 0.35) {
        let currentVelocity = touchVelocity;
        const stepThreshold = 20;
        let momentumAccum = 0;

        const runMomentum = () => {
          momentumAccum += currentVelocity * 16;
          currentVelocity *= 0.91; // friction decay

          while (Math.abs(momentumAccum) >= stepThreshold) {
            const isScrollUp = momentumAccum > 0;
            if (isScrollUp) {
              momentumAccum -= stepThreshold;
            } else {
              momentumAccum += stepThreshold;
            }
            dispatchSyntheticWheel(isScrollUp ? -100 : 100, lastTouchX, lastTouchY);
          }

          if (Math.abs(currentVelocity) > 0.05) {
            momentumRafId = requestAnimationFrame(runMomentum);
          } else {
            momentumRafId = null;
          }
        };

        momentumRafId = requestAnimationFrame(runMomentum);
      }
    };

    const handleTouchCancel = () => {
      isVerticalScrolling = false;
      if (momentumRafId !== null) {
        cancelAnimationFrame(momentumRafId);
        momentumRafId = null;
      }
    };

    if (containerEl) {
      containerEl.addEventListener("mousedown", handleMouseCapture, true);
      containerEl.addEventListener("mouseup", handleMouseCapture, true);
      containerEl.addEventListener("mouseup", handleMouseUp);
      containerEl.addEventListener("touchstart", handleTouchStart, { passive: true });
      containerEl.addEventListener("touchmove", handleTouchMove, { passive: false });
      containerEl.addEventListener("touchend", handleTouchEnd, { passive: true });
      containerEl.addEventListener("touchcancel", handleTouchCancel, { passive: true });
    }

    const isLinuxDesktop =
      typeof navigator !== "undefined" &&
      /linux/i.test(navigator.userAgent) &&
      !/android/i.test(navigator.userAgent);

    // Load WebGL hardware acceleration only on non-Linux desktop.
    // On Linux (Tauri WebKitGTK) and Mobile (Android/iOS WebView), WebGL canvas compositor layers suffer from
    // frame drops, buffer reallocation blanking during orientation/keyboard/splitter resize,
    // and context loss. The built-in DOM renderer in xterm 5 is rock-solid, ultra-fast, zero-memory-leak,
    // and completely immune to WebView canvas flickering.
    if (!isMobileDevice && !isLinuxDesktop) {
      try {
        const webglAddon = new WebglAddon();
        webglAddon.onContextLoss(() => {
          console.warn("Terminal WebGL context lost, disposing addon gracefully...");
          webglAddon.dispose();
        });
        term.loadAddon(webglAddon);
      } catch (e) {
        console.warn("WebGL addon unavailable, falling back to DOM renderer:", e);
      }
    }

    fitAddon.fit();
    fitAddonRef.current = fitAddon;
    termRef.current = term;

    let isDisposed = false;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let textareaClearTimer: ReturnType<typeof setTimeout> | null = null;
    let connectTimeout: ReturnType<typeof setTimeout> | null = null;

    // Track IME composition lifecycle and paste payloads to guard against duplicate input emissions
    let isComposing = false;
    let lastCompositionEndTime = 0;
    let lastComposedText = "";
    let lastSentData = "";
    let lastSentTime = 0;
    let lastPastedData = "";
    let lastPastedTime = 0;

    const textarea = term.textarea;
    const termElement = term.element;

    const handlePaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text/plain");
      if (text) {
        lastPastedData = text;
        lastPastedTime = performance.now();
      }

      // Prevent the browser's default DOM paste insertion into the hidden helper textarea.
      // xterm.js handles paste by reading e.clipboardData directly and emitting it to terminal,
      // but upstream xterm.js omits e.preventDefault(). This causes the browser to dump the pasted
      // text into the helper textarea. When the user subsequently enters Chinese (IME),
      // xterm's CompositionHelper calculates offsets against this stale residue or diffs it,
      // causing the previously pasted text to be re-emitted ("重复粘贴一次").
      e.preventDefault();

      if (textarea) {
        textarea.value = "";
      }
      setTimeout(() => {
        if (textarea && !isComposing) {
          textarea.value = "";
        }
      }, 0);
    };

    const handleCompositionStart = () => {
      isComposing = true;
      if (textareaClearTimer) {
        clearTimeout(textareaClearTimer);
        textareaClearTimer = null;
      }
      // Ensure hidden textarea is completely empty before xterm's CompositionHelper computes composition start index
      if (textarea) {
        textarea.value = "";
      }
    };

    const handleCompositionUpdate = () => {
      isComposing = true;
    };

    const handleCompositionEnd = (e: CompositionEvent) => {
      isComposing = false;
      lastCompositionEndTime = performance.now();
      lastComposedText = e.data || "";

      // Schedule safe clearing of the hidden textarea value once xterm's microtask tick completes.
      if (textareaClearTimer) clearTimeout(textareaClearTimer);
      textareaClearTimer = setTimeout(() => {
        if (textarea && !isComposing) {
          textarea.value = "";
        }
      }, 10);
    };

    if (textarea) {
      textarea.addEventListener("paste", handlePaste, true);
      textarea.addEventListener("compositionstart", handleCompositionStart, true);
      textarea.addEventListener("compositionupdate", handleCompositionUpdate, true);
      textarea.addEventListener("compositionend", handleCompositionEnd, true);
    }
    if (termElement) {
      termElement.addEventListener("paste", handlePaste, true);
    }

    let tmuxSafetyTimeout: ReturnType<typeof setTimeout> | null = null;

    // Double-buffering queue to coalesce full-screen clear sequences with subsequent redraw data
    let pendingClearBuffer: Uint8Array[] = [];
    let clearCoalesceTimer: ReturnType<typeof setTimeout> | null = null;

    const flushPendingClearBuffer = () => {
      if (clearCoalesceTimer) {
        clearTimeout(clearCoalesceTimer);
        clearCoalesceTimer = null;
      }
      if (pendingClearBuffer.length > 0 && termRef.current) {
        let totalLen = 0;
        for (const buf of pendingClearBuffer) totalLen += buf.length;
        const combined = new Uint8Array(totalLen);
        let offset = 0;
        for (const buf of pendingClearBuffer) {
          combined.set(buf, offset);
          offset += buf.length;
        }
        pendingClearBuffer = [];
        termRef.current.write(combined);
      }
    };

    const startSession = async () => {
      if (isDisposed) return;

      // Close previous backend session if any (non-blocking fire-and-forget to avoid deadlock)
      const previousId = backendSessionIdRef.current;
      if (previousId) {
        backendSessionIdRef.current = null;
        updateBackendSessionId(session.id, null);
        safeInvoke("terminal_close", { sessionId: previousId }).catch(() => {});
      }

      // Ensure tmux attach command is always present if session is associated with tmux
      const tmuxName = session.tmuxSessionName;
      if (tmuxName && !session.pendingCommand) {
        useTerminalStore.getState().setPendingCommand(
          session.id,
          TMUX_SETUP_AND_ATTACH(tmuxName)
        );
      }

      if (isTmuxSession) {
        isAttachingTmuxRef.current = true;
        setIsAttachingTmux(true);
        tmuxPreambleBufferRef.current = [];

        if (tmuxSafetyTimeout) clearTimeout(tmuxSafetyTimeout);
        tmuxSafetyTimeout = setTimeout(() => {
          if (isAttachingTmuxRef.current) {
            isAttachingTmuxRef.current = false;
            setIsAttachingTmux(false);
            if (termRef.current && tmuxPreambleBufferRef.current.length > 0) {
              for (const chunk of tmuxPreambleBufferRef.current) {
                termRef.current.write(chunk);
              }
              tmuxPreambleBufferRef.current = [];
            }
          }
        }, 1200);
      } else {
        isAttachingTmuxRef.current = false;
        setIsAttachingTmux(false);
      }

      updateSessionStatus(session.id, "connecting");

      // Create a fresh Tauri Channel for EVERY session attempt so it always has an active registered callback
      const channel = new Channel<number[] | Uint8Array>();
      activeChannelRef.current = channel;
      channel.onmessage = (message) => {
        if (isDisposed || activeChannelRef.current !== channel) return;
        const data = message instanceof Uint8Array ? message : new Uint8Array(message);

        if (isAttachingTmuxRef.current) {
          const markerIdx = findTmuxStartMarker(data);
          if (markerIdx !== -1) {
            // TMUX session established! Discard shell prompt / echo preamble, write clean tmux frame
            isAttachingTmuxRef.current = false;
            setIsAttachingTmux(false);
            if (tmuxSafetyTimeout) {
              clearTimeout(tmuxSafetyTimeout);
              tmuxSafetyTimeout = null;
            }
            tmuxPreambleBufferRef.current = [];
            const cleanTmuxData = data.subarray(markerIdx);
            term.write(cleanTmuxData);
            return;
          } else {
            // Buffer preamble (motd, prompt, command echo) in case of timeout fallback
            tmuxPreambleBufferRef.current.push(data);
            return;
          }
        }

        // Atomic Frame Coalescing:
        // When a small chunk containing full-screen clear sequences arrives (e.g. TMUX full redraw),
        // hold it for up to 10ms to coalesce with the immediately following text redraw packet,
        // preventing the terminal from briefly rendering a blank empty screen (eliminating screen flash).
        if (hasClearScreenMarker(data) && data.length < 512) {
          flushPendingClearBuffer();
          pendingClearBuffer.push(data);
          clearCoalesceTimer = setTimeout(() => {
            flushPendingClearBuffer();
          }, 10);
          return;
        }

        if (pendingClearBuffer.length > 0) {
          pendingClearBuffer.push(data);
          flushPendingClearBuffer();
          return;
        }

        term.write(data);
      };

      // Verify server connection status and self-heal if disconnected
      const connState = useConnectionStore.getState();
      const currentServerStatus = connState.serverStates[session.serverId];
      if (currentServerStatus !== "connected") {
        term.writeln("\r\n\x1b[36m[Remora] Reconnecting SSH server...\x1b[0m");
        try {
          connState.setServerState(session.serverId, "connecting");
          await connectServerWithTofu(session.serverId);
          connState.setServerState(session.serverId, "connected");
          connState.setActiveServerId(session.serverId);
        } catch (e) {
          updateSessionStatus(session.id, "disconnected");
          connState.setServerState(session.serverId, "failed", { error: String(e) });
          term.writeln(`\r\n\x1b[31m[Remora] SSH connection failed: ${e}\x1b[0m`);
          term.writeln("\x1b[33mPress [Enter] or click 'Reconnect' to retry.\x1b[0m\r\n");
          return;
        }
      }

      if (connectTimeout) clearTimeout(connectTimeout);
      connectTimeout = setTimeout(() => {
        if (!backendSessionIdRef.current && !isDisposed) {
          updateSessionStatus(session.id, "disconnected");
          updateBackendSessionId(session.id, null);
          term.writeln("\r\n\x1b[31m[Remora] Connection handshake timed out (15s).\x1b[0m");
          term.writeln("\x1b[33mPress [Enter] or click 'Reconnect' to retry. (提示: 配合 TMUX 即可无缝续接后台任务)\x1b[0m\r\n");
        }
      }, 15000);

      safeInvoke<string>("terminal_open", {
        serverId: session.serverId,
        cols: term.cols || 80,
        rows: term.rows || 24,
        initialDir: session.initialDir || null,
        remoteProxy: session.remoteProxy || null,
        onData: channel,
      })
        .then((backendId) => {
          if (connectTimeout) {
            clearTimeout(connectTimeout);
            connectTimeout = null;
          }
          if (isDisposed || activeChannelRef.current !== channel) {
            safeInvoke("terminal_close", { sessionId: backendId }).catch(() => {});
            return;
          }
          backendSessionIdRef.current = backendId;
          updateSessionStatus(session.id, "connected");
          updateBackendSessionId(session.id, backendId);
        })
        .catch((err) => {
          if (connectTimeout) {
            clearTimeout(connectTimeout);
            connectTimeout = null;
          }
          if (tmuxSafetyTimeout) {
            clearTimeout(tmuxSafetyTimeout);
            tmuxSafetyTimeout = null;
          }
          isAttachingTmuxRef.current = false;
          setIsAttachingTmux(false);
          console.error("Failed to open terminal session:", err);
          updateSessionStatus(session.id, "disconnected");
          updateBackendSessionId(session.id, null);
          term.writeln(`\r\n\x1b[31m[Remora] Error opening terminal: ${formatErrorMessage(err)}\x1b[0m`);
          term.writeln("\x1b[33mPress [Enter] or click 'Reconnect' to retry.\x1b[0m\r\n");
        });
    };

    startSessionRef.current = startSession;
    startSession();

    // Send user input to backend with high-precision IME deduplication
    term.onData(async (inputData) => {
      // When session is disconnected, pressing Enter or Space attempts automatic reconnection
      if (!backendSessionIdRef.current) {
        if (inputData === "\r" || inputData === "\n" || inputData === " ") {
          reconnectSession(session.id);
        }
        return;
      }

      const now = performance.now();
      const timeSinceComposition = now - lastCompositionEndTime;
      const timeSinceLastSend = now - lastSentTime;

      // 1. Stale paste re-emission guard during IME:
      // If xterm's CompositionHelper or textarea diff attempts to re-emit the text that was
      // previously pasted while we are composing or shortly after composition, drop it!
      const isRecentComposition = isComposing || (lastCompositionEndTime > 0 && timeSinceComposition < 250);
      if (
        isRecentComposition &&
        lastPastedData &&
        inputData === lastPastedData &&
        now - lastPastedTime < 60000
      ) {
        return;
      }

      // 2. High-precision IME deduplication guard
      const isCjkOrMultiChar = inputData.length > 1 || /[^\x00-\x7F]/.test(inputData);
      if (
        isRecentComposition &&
        inputData === lastSentData &&
        timeSinceLastSend < 100 &&
        (inputData === lastComposedText || isCjkOrMultiChar)
      ) {
        return;
      }

      lastSentData = inputData;
      lastSentTime = now;

      try {
        const bytes = Array.from(new TextEncoder().encode(inputData));
        await safeInvoke("terminal_write", {
          sessionId: backendSessionIdRef.current,
          data: bytes,
        });
      } catch (err) {
        console.warn("Failed to write to terminal, session disconnected:", err);
        backendSessionIdRef.current = null;
        updateSessionStatus(session.id, "disconnected");
        updateBackendSessionId(session.id, null);
        term.writeln(
          "\r\n\x1b[33m[Remora] Terminal session disconnected. Press [Enter] or click 'Reconnect' to restore.\x1b[0m\r\n"
        );
      }
    });

    // Track last sent dimensions to deduplicate terminal_resize calls.
    // TMUX redraws the entire alternate screen buffer with clear-screen escape sequences (\x1b[H\x1b[2J)
    // whenever it receives SIGWINCH. Deduplicating dimensions ensures TMUX never clears screen unless
    // rows or cols actually changed.
    let lastCols = term.cols || 80;
    let lastRows = term.rows || 24;

    // Resize observer to synchronize terminal dimensions with RAF coalescing
    let resizeRafId: number | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (!containerRef.current || !fitAddonRef.current || isDisposed) return;
      const container = containerRef.current;
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return;

      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (isDisposed || !fitAddonRef.current || !containerRef.current) return;
        try {
          const proposed = fitAddonRef.current.proposeDimensions();
          if (!proposed || proposed.cols <= 0 || proposed.rows <= 0) return;

          // If calculated dimensions match current dimensions, skip fit() to avoid redundant layout reflows
          if (proposed.cols === lastCols && proposed.rows === lastRows) {
            return;
          }

          fitAddonRef.current.fit();
          const currentTerm = termRef.current;
          const currentBackendId = backendSessionIdRef.current;
          if (currentTerm && currentBackendId && currentTerm.cols > 0 && currentTerm.rows > 0) {
            if (currentTerm.cols === lastCols && currentTerm.rows === lastRows) {
              return;
            }
            if (resizeTimer) clearTimeout(resizeTimer);
            // Debounce 150ms on mobile (to allow virtual keyboard insets animation to settle) and 80ms on desktop
            const debounceDelay = isMobileDevice ? 150 : 80;
            resizeTimer = setTimeout(() => {
              if (isDisposed || !backendSessionIdRef.current) return;
              const termInstance = termRef.current;
              if (!termInstance || termInstance.cols <= 0 || termInstance.rows <= 0) return;
              if (termInstance.cols === lastCols && termInstance.rows === lastRows) return;
              lastCols = termInstance.cols;
              lastRows = termInstance.rows;
              safeInvoke("terminal_resize", {
                sessionId: backendSessionIdRef.current,
                cols: termInstance.cols,
                rows: termInstance.rows,
              }).catch(console.error);
            }, debounceDelay);
          }
        } catch {
          // ignore layout transitions
        }
      });
    });

    resizeObserver.observe(containerRef.current);

    const handleOpenTerminalSearch = () => {
      if (!isActiveRef.current) return;
      setIsSearchOpen(true);
      setTimeout(() => searchInputRef.current?.focus(), 20);
    };
    window.addEventListener("remora:open-terminal-search", handleOpenTerminalSearch);

    return () => {
      isDisposed = true;
      window.removeEventListener("remora:open-terminal-search", handleOpenTerminalSearch);
      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (textareaClearTimer) clearTimeout(textareaClearTimer);
      if (connectTimeout) clearTimeout(connectTimeout);
      if (tmuxSafetyTimeout) clearTimeout(tmuxSafetyTimeout);
      if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
      if (copyToastTimerRef.current) clearTimeout(copyToastTimerRef.current);
      flushPendingClearBuffer();
      osc52Disposable.dispose();
      if (termElement) {
        termElement.removeEventListener("paste", handlePaste, true);
      }
      if (textarea) {
        textarea.removeEventListener("paste", handlePaste, true);
        textarea.removeEventListener("compositionstart", handleCompositionStart, true);
        textarea.removeEventListener("compositionupdate", handleCompositionUpdate, true);
        textarea.removeEventListener("compositionend", handleCompositionEnd, true);
      }
      if (momentumRafId !== null) {
        cancelAnimationFrame(momentumRafId);
        momentumRafId = null;
      }
      if (containerEl) {
        containerEl.removeEventListener("mousedown", handleMouseCapture, true);
        containerEl.removeEventListener("mouseup", handleMouseCapture, true);
        containerEl.removeEventListener("mouseup", handleMouseUp);
        containerEl.removeEventListener("touchstart", handleTouchStart);
        containerEl.removeEventListener("touchmove", handleTouchMove);
        containerEl.removeEventListener("touchend", handleTouchEnd);
        containerEl.removeEventListener("touchcancel", handleTouchCancel);
      }
      resizeObserver.disconnect();
      const currentBackendId = backendSessionIdRef.current;
      if (currentBackendId) {
        safeInvoke("terminal_close", { sessionId: currentBackendId }).catch(console.error);
      }
      term.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
    };
  }, [session.id, session.serverId, session.initialDir, session.remoteProxy, updateSessionStatus, updateBackendSessionId, reconnectSession]);

  // Apply live terminal appearance settings (fontSize, scrollback, cursorStyle)
  useEffect(() => {
    const term = termRef.current;
    const fitAddon = fitAddonRef.current;
    if (!term) return;
    term.options.fontSize = terminalFontSize;
    term.options.scrollback = terminalScrollback;
    term.options.cursorStyle = terminalCursorStyle;
    try {
      fitAddon?.fit();
    } catch {}
  }, [terminalFontSize, terminalScrollback, terminalCursorStyle]);

  // Gate cursor blink on active tab, window focus, and foreground visibility to avoid idle repaints
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = shouldBlinkCursor;
  }, [shouldBlinkCursor]);

  // Handle explicit session reconnect trigger (from Tab button, Enter key, or overlay button)
  useEffect(() => {
    const currentCount = session.reconnectCount || 0;
    if (currentCount > lastReconnectCountRef.current) {
      lastReconnectCountRef.current = currentCount;
      if (termRef.current) {
        termRef.current.writeln("\r\n\x1b[36m[Remora] Reconnecting terminal session...\x1b[0m");
      }
      startSessionRef.current?.();
    }
  }, [session.reconnectCount]);

  // Fit and focus when switching to active tab or switching back to mobile terminal
  useEffect(() => {
    const isVisible = isActive && (!isMobile || mobileTab === "terminal");
    if (isVisible && fitAddonRef.current && termRef.current && containerRef.current) {
      const container = containerRef.current;
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return;

      const timer = setTimeout(() => {
        try {
          const proposed = fitAddonRef.current?.proposeDimensions();
          if (proposed && proposed.cols > 0 && proposed.rows > 0) {
            if (proposed.cols !== termRef.current?.cols || proposed.rows !== termRef.current?.rows) {
              fitAddonRef.current?.fit();
            }
          }
          // Auto-focus terminal on desktop for immediate keyboard input.
          // On mobile, skip auto-focusing on tab switch to avoid popping up IME keyboard
          // and triggering unnecessary viewport insets layout recalculations.
          if (!isMobileDevice) {
            termRef.current?.focus();
          }
        } catch {
          // ignore layout timing
        }
      }, 30);
      return () => clearTimeout(timer);
    }
  }, [isActive, isMobile, mobileTab, isMobileDevice]);

  const runTerminalSearch = (direction: "next" | "prev", queryOverride?: string) => {
    const q = queryOverride !== undefined ? queryOverride : searchQuery;
    const addon = searchAddonRef.current;
    if (!addon || !q) return;
    const opts = { caseSensitive: searchCaseSensitive, regex: searchRegex };
    if (direction === "prev") {
      addon.findPrevious(q, opts);
    } else {
      addon.findNext(q, opts);
    }
  };

  const positionClass =
    splitRole === "left"
      ? "top-0 bottom-0 left-0 w-1/2 border-r border-vscode-border"
      : splitRole === "right"
      ? "top-0 bottom-0 right-0 w-1/2"
      : "inset-0";

  return (
    <div
      data-terminal-container="true"
      onMouseDown={() => {
        if (!isActive) {
          useTerminalStore.getState().setActiveSession(session.id);
        }
      }}
      style={{
        visibility: isActive || splitRole !== "none" ? "visible" : "hidden",
        pointerEvents: isActive || splitRole !== "none" ? "auto" : "none",
      }}
      className={`h-full absolute ${positionClass} overflow-hidden ${
        isActive ? "z-10" : splitRole !== "none" ? "z-5" : "z-0"
      }`}
    >
      {/* In-Terminal Search Bar (Ctrl+Shift+F) */}
      {isSearchOpen && (
        <div className="absolute top-2 right-4 z-40 flex items-center gap-1 px-2 py-1 rounded-lg bg-[#252526]/95 border border-vscode-activityBarActive/60 shadow-2xl backdrop-blur-md text-xs">
          <Search className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              const val = e.target.value;
              setSearchQuery(val);
              if (val) runTerminalSearch("next", val);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                runTerminalSearch(e.shiftKey ? "prev" : "next");
              } else if (e.key === "Escape") {
                e.preventDefault();
                setIsSearchOpen(false);
                termRef.current?.focus();
              }
            }}
            placeholder="搜索终端历史..."
            className="w-40 bg-[#141414] border border-vscode-border rounded px-2 py-0.5 text-xs text-vscode-textBright outline-none focus:border-vscode-activityBarActive"
          />
          <button
            type="button"
            onClick={() => setSearchCaseSensitive((v) => !v)}
            title="区分大小写"
            className={`px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer ${
              searchCaseSensitive
                ? "bg-vscode-activityBarActive text-white"
                : "text-vscode-textMuted hover:text-white"
            }`}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setSearchRegex((v) => !v)}
            title="正则表达式"
            className={`px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer ${
              searchRegex
                ? "bg-vscode-activityBarActive text-white"
                : "text-vscode-textMuted hover:text-white"
            }`}
          >
            .*
          </button>
          <button
            type="button"
            onClick={() => runTerminalSearch("prev")}
            title="上一个匹配 (Shift+Enter)"
            className="p-0.5 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => runTerminalSearch("next")}
            title="下一个匹配 (Enter)"
            className="p-0.5 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              termRef.current?.focus();
            }}
            title="关闭 (Esc)"
            className="p-0.5 rounded hover:bg-vscode-hover text-vscode-textMuted hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Stealth TMUX Attaching Overlay */}
      {isAttachingTmux && session.status !== "disconnected" && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#181818] select-none animate-in fade-in duration-100">
          <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-vscode-sidebar/95 border border-vscode-border shadow-2xl backdrop-blur-md">
            <RefreshCw className="w-4 h-4 text-vscode-activityBarActive animate-spin" />
            <span className="text-xs font-medium text-vscode-textBright">
              正在接入 TMUX 会话{" "}
              <span className="text-amber-400 font-mono font-semibold">
                {session.tmuxSessionName || ""}
              </span>
              ...
            </span>
          </div>
        </div>
      )}

      {/* Disconnected floating recovery badge */}
      {session.status === "disconnected" && (
        <div className="absolute top-2 right-4 z-20 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#241212]/95 border border-red-500/50 text-red-200 text-xs shadow-xl backdrop-blur-md select-none animate-in fade-in duration-150">
          <span className="w-2 h-2 rounded-full bg-red-400" />
          <span className="font-mono text-[11px] font-medium">Disconnected</span>
          <button
            onClick={() => reconnectSession(session.id)}
            className="ml-1 px-2.5 py-1 rounded bg-red-800 hover:bg-red-700 active:bg-red-900 text-white font-medium text-[11px] flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
            title="重新打开并恢复终端"
          >
            <RotateCcw className="w-3 h-3" />
            {session.tmuxSessionName ? "恢复 TMUX" : "重新连接"}
          </button>
          <button
            onClick={() => removeSession(session.id)}
            className="p-1 rounded hover:bg-red-900/60 text-red-300 hover:text-white transition-colors cursor-pointer"
            title="关闭该终端标签页"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Connecting floating badge (shown only when not in stealth overlay) */}
      {session.status === "connecting" && !isAttachingTmux && (
        <div className="absolute top-2 right-4 z-20 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#13202e]/90 border border-sky-500/40 text-sky-200 text-xs shadow-md backdrop-blur-xs select-none">
          <RefreshCw className="w-3 h-3 text-sky-400 animate-spin" />
          <span className="font-mono text-[11px]">
            {session.tmuxSessionName ? "正在恢复 TMUX..." : "Connecting..."}
          </span>
        </div>
      )}

      {/* Quick Copy Feedback Toast */}
      {copyToast && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-950/90 border border-emerald-500/50 text-emerald-200 text-xs shadow-xl backdrop-blur-md select-none animate-in fade-in zoom-in-95 duration-100">
          <CopyIcon className="w-3.5 h-3.5 text-emerald-400" />
          <span className="font-mono text-[11px] font-medium">已复制到剪贴板</span>
        </div>
      )}



      {/* Terminal View Container with safe breathing padding */}
      <div className="w-full h-full bg-[#181818] px-2 pt-1 pb-1 overflow-hidden flex flex-col">
        <div
          ref={containerRef}
          className="w-full flex-1 overflow-hidden touch-none"
          style={{ touchAction: "none" }}
        />
      </div>
    </div>
  );
};
