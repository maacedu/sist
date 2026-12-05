import React, { useState } from 'react';
import { Download, Share2, WifiOff, X } from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  useEscapeKey(showIOSGuide, () => setShowIOSGuide(false));

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button type="button" onClick={install} className="ios-btn-secondary">
        <Download className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
        Instalar App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="ios-btn-secondary"
        >
          <Share2 className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          Instalar iOS
        </button>

        {showIOSGuide && (
          <div className="ios-modal-backdrop" onClick={() => setShowIOSGuide(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Instalar no iPhone ou iPad"
              className="ios-modal-sheet max-w-sm"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Instalar no iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
                  aria-label="Fechar"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-4 space-y-2.5 text-sm text-[#3A3A3C] dark:text-[#EBEBF5]/85">
                <li>
                  1. Toque no botão <strong>Compartilhar</strong> na barra inferior do Safari.
                </li>
                <li>
                  2. Role para baixo e toque em <strong>Adicionar à Tela de Início</strong>.
                </li>
                <li>
                  3. Confirme em <strong>Adicionar</strong> para abrir como aplicativo.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="ios-btn-primary mt-5 w-full py-3 text-sm"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-16 left-4 z-50 flex items-center gap-2 rounded-[14px] border border-amber-300/60 bg-amber-50/95 px-3.5 py-2.5 text-xs font-semibold text-amber-900 shadow-lg backdrop-blur-xl lg:bottom-5 dark:border-amber-700/60 dark:bg-[#2C2C2E]/95 dark:text-amber-200">
      <WifiOff className="h-3.5 w-3.5" />
      Modo Offline — Alterações serão sincronizadas ao reconectar.
    </div>
  );
};
