import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Ocorreu um erro inesperado na aplicação.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary capturou erro:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let displayMsg = 'Ocorreu uma falha inesperada na tela. Tente novamente ou recarregue o aplicativo.';
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed && typeof parsed === 'object' && parsed.error) {
          displayMsg =
            'Não foi possível concluir a comunicação com o servidor de dados. Verifique sua conexão ou suas permissões de acesso.';
        }
      } catch {
        if (this.state.message && !this.state.message.includes('{') && this.state.message.length < 180) {
          displayMsg = this.state.message;
        }
      }

      return (
        <div className="flex min-h-screen items-center justify-center bg-[#DCE8F8] p-6 dark:bg-[#0B0F17]">
          <div className="ios-card w-full max-w-md p-6">
            <div className="flex items-center gap-3 text-[#D92D20] dark:text-[#FF453A]">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Atenção no Sistema
              </h2>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[#3A3A3C] dark:text-[#EBEBF5]/85">
              {displayMsg}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="ios-btn-secondary px-4 py-2 text-sm"
              >
                Tentar novamente
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="ios-btn-primary px-4 py-2 text-sm"
              >
                <RefreshCw className="h-4 w-4" />
                Recarregar Aplicação
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
