// Punto di ingresso su Netlify (Functions v2). Gestisce tutte le chiamate /api/* e i file /_blob/*.
// I dati e le locandine sono salvati in Netlify Blobs: nessun database da configurare.
import { getStore } from '@netlify/blobs';
import { createApp } from '../lib/app.mjs';

let app; // riusato tra le richieste della stessa istanza (serve anche al limite dei tentativi di accesso)

export default async (req) => {
  if (!app) {
    app = createApp({
      db: getStore({ name: 'agenda-db', consistency: 'strong' }),
      assets: getStore({ name: 'agenda-assets', consistency: 'strong' }),
      env: process.env,
    });
  }
  return app.handle(req);
};

export const config = { path: ['/api/*', '/_blob/*'] };
