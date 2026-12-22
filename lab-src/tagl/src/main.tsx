import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initPersistence } from './store/persistence';
import './styles.css';

import { applyFont, applyTheme } from './ui/theme';

applyTheme();
applyFont();
initPersistence();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
