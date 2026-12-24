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

function renderApp(msalError?: string | null) {
  const tree = (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ThemeProvider>
          <App msalError={msalError} />
        </ThemeProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );

  root.render(msalError ? tree : <MsalProvider instance={msal}>{tree}</MsalProvider>);
}

if (msalConfigError) {
  renderApp(msalConfigError);
} else {
  msal
    .initialize()
    .then(() => renderApp(null))
    .catch((err: unknown) => {
      renderApp(
        err instanceof Error && err.message
          ? `Sign-in could not be initialized: ${err.message}`
          : 'Sign-in could not be initialized. Please reload and try again.',
      );
    });
}
