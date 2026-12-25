import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initCrashJournal } from './store/crashJournal';
import { initPersistence } from './store/persistence';
import { initProgramWindow } from './store/programWindow';
import { initHandoff } from './store/handoff';
import './styles.css';

import { applyFont, applyTheme } from './ui/theme';

applyTheme();
applyFont();
const saved = initPersistence();
const settled = initCrashJournal(saved);
initProgramWindow();
initHandoff(Promise.all([saved.restored, settled]));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
