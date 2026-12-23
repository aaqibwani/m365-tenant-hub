import { MsalProvider } from '@azure/msal-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { msal, msalConfigError } from './msal';
import { readStoredColorMode, ThemeProvider } from './theme';
import './styles.css';

document.documentElement.setAttribute('data-theme', 'fleetora');
document.documentElement.setAttribute('data-color-mode', readStoredColorMode());

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1 } } });
const root = ReactDOM.createRoot(document.getElementById('root')!);

function renderInitError(message: string) {
  root.render(
    <main className="main">
      <section className="card err" role="alert">
        <h1>Unable to start application</h1>
        <p>{message}</p>
        <button className="button primary" type="button" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </section>
    </main>,
  );
}

if (msalConfigError) {
  renderInitError(msalConfigError);
} else {
  msal
    .initialize()
    .then(() => {
      root.render(
        <MsalProvider instance={msal}>
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <ThemeProvider>
                <App />
              </ThemeProvider>
            </BrowserRouter>
          </QueryClientProvider>
        </MsalProvider>,
      );
    })
    .catch((err: unknown) => {
      renderInitError(
        err instanceof Error && err.message
          ? `Sign-in could not be initialized: ${err.message}`
          : 'Sign-in could not be initialized. Please reload and try again.',
      );
    });
}
