# Agenda Istituzionale — copia autonoma del progetto

Applicazione web per raccogliere le locandine degli appuntamenti istituzionali, leggerle in automatico, tenerle in una griglia cronologica a nove colonne, archiviare da sola gli eventi passati ed esportare in Word e PDF.
È la stessa applicazione dell'artefatto di Claude: **il codice dell'agenda (`public/index.html`) è identico**, salvo un unico messaggio (il limite di dimensione dei file, ora circa 5 MB invece di 20 MB). Tutto il resto è ciò che serve per farla vivere fuori da Claude.

## Contenuto

```
public/index.html          l'applicazione completa (HTML + CSS + JavaScript, senza React, senza fase di build)
public/claude-shim.js      livello di compatibilità: sostituisce i servizi di Claude con il tuo server
public/favicon.svg         icona
netlify/functions/api.mjs  ingresso delle funzioni Netlify (/api/* e /_blob/*)
netlify/lib/app.mjs        logica del server: accesso, archivio, locandine, lettura automatica, copia dati
netlify.toml               configurazione di pubblicazione e intestazioni di sicurezza
package.json               dipendenze (una sola: @netlify/blobs) e comandi
.env.example               variabili d'ambiente da impostare
scripts/                   server locale, esportazione e importazione dei dati
test/, test-e2e/           prove automatiche (13 sul server, 24 nel browser)
dati-esportati/            copia dei dati presenti nell'artefatto il 4 dicembre 2026 (vedi "Trasferire i dati")
```

Immagini e risorse: l'applicazione non usa immagini proprie. L'unica risorsa è `favicon.svg`; le locandine caricate sono dati, non parte del codice.

## Funzionalità (tutte conservate)

- Caricamento di locandine JPG/JPEG/PNG/PDF, anche più d'una, con trascinamento; lettura automatica e scheda precompilata da controllare.
- Griglia a 9 colonne in ordine cronologico (giorno, data, ora, luogo, tipo, titolo e descrizione, organizzatore, invito specifico, RSVP/Iscrizione), che su telefono diventa una scheda per evento.
- Regole RSVP/Iscrizione, giorno della settimana calcolato, rilevamento dei duplicati (stesso file o stesso contenuto), avvisi su dati illeggibili o contraddittori, nessun dato inventato.
- Modifica manuale completa, aggiunta di eventi senza locandina, ricerca e filtri.
- Archivio automatico dal giorno successivo all'evento (fuso Europe/Rome); non si cancella nulla.
- Esportazione Word (.docx) e PDF in tre modalità (in programma / archivio / completo) e per eventi selezionati, orizzontale, intestazioni ripetute, link cliccabili, anteprima.
- Panoramica, sezioni Carica locandine / Eventi in programma / Archivio eventi / Esportazione, tema chiaro e scuro, uso da telefono.
- Archivio condiviso tra dispositivi (aggiornamento automatico ogni 5 secondi) e accesso con password.

## Dipendenze dai servizi di Claude e cosa le sostituisce

| Nell'artefatto | Qui |
|---|---|
| Archivio condiviso `db` (account claude.ai) | Netlify Blobs, tramite `/api/db/*` |
| Archivio file `assets` (`/_blob/<id>`) | Netlify Blobs, tramite `/api/assets` e `/_blob/<id>` (stessi indirizzi) |
| Lettura automatica `sample` (usa l'account Claude di chi guarda) | **API Anthropic**, con una tua chiave (`ANTHROPIC_API_KEY`), tenuta solo sul server. **Ha un costo a consumo** |
| Download `downloads` | Download normale del browser |
| Utente e permessi `user` | Password unica (`APP_PASSWORD`): chi entra può modificare |
| Accesso con l'account claude.ai | Password con sessione di 30 giorni (cookie protetto) |

Restano servizi esterni, caricati dal browser: Google Fonts (caratteri; senza, la pagina usa caratteri di sistema), cdnjs (pdf.js, solo per leggere i PDF) e jsDelivr (pdf-lib, per l'esportazione PDF). Se vuoi eliminarli, scarica i file e mettili in `public/`, poi aggiorna gli indirizzi in `public/index.html` (costanti `LIBS` e `PDFJS_WORKER`) e la Content-Security-Policy in `netlify.toml`.

## Pubblicare su Netlify

1. Metti la cartella su GitHub (oppure usa `npx netlify deploy --prod` dalla cartella, dopo `npm install`).
2. Su Netlify: *Add new site → Import from Git*, scegli il repository. Non servono comandi di build; la cartella pubblicata è `public` (già in `netlify.toml`).
3. *Site configuration → Environment variables*, aggiungi:
   - `APP_PASSWORD` — la password (obbligatoria, lunga);
   - `SESSION_SECRET` — 32+ caratteri casuali (consigliata);
   - `ANTHROPIC_API_KEY` — chiave da console.anthropic.com (senza, la lettura automatica è spenta e le schede si compilano a mano);
   - `ANTHROPIC_MODEL` — facoltativa, predefinito `claude-sonnet-5-5`;
   - `SAMPLE_TIMEOUT_MS` — facoltativa; vedi i limiti.
4. Ripubblica il sito (*Deploys → Trigger deploy*) dopo aver impostato le variabili. Apri l'indirizzo `.netlify.app`, entra con la password.

Dati e locandine stanno in Netlify Blobs: non c'è nessun database da creare.

## Provare in locale

```
npm install
cp .env.example .env     # poi modifica APP_PASSWORD (e la chiave, se vuoi la lettura automatica)
npm run dev              # http://localhost:8888, dati nella cartella .dev-data
npm test                 # prove del server
```

## Trasferire i dati

Il formato è una cartella con `dati.json` (eventi e impostazioni) e `locandine/<id>.<estensione>`.

- **Da questa agenda a un'altra (o copia di sicurezza):**
  `APP_URL=https://tuosito.netlify.app APP_PASSWORD=... npm run esporta-dati -- cartella`
- **Dentro una nuova agenda:**
  `APP_URL=https://tuosito.netlify.app APP_PASSWORD=... npm run importa-dati -- cartella`
  Non cancella nulla: gli eventi con lo stesso identificativo vengono sovrascritti, le locandine mantengono lo stesso id.
- **Dati dell'artefatto di Claude:** l'artefatto non ha un pulsante di esportazione. Il 4 dicembre 2026 conteneva un solo evento (« Virtual Policy Forum on EU Policies and Diversity Management », 7/12/2026) con la sua locandina: sono in `dati-esportati/`. Il 9 dicembre le due copie dell'artefatto risultavano **vuote** (evento probabilmente eliminato), quindi quella cartella è solo un'istantanea e un esempio. Se in futuro nell'artefatto ci saranno altri eventi, chiedi a Claude di esportarli nello stesso formato, oppure reinseriscili.
  Se non vuoi quell'evento, non importare la cartella.

## Se qualcosa non funziona

Dopo l'accesso apri `https://tuosito.netlify.app/api/health`: prova a scrivere e leggere sia l'archivio degli eventi sia quello delle locandine, e controlla le variabili d'ambiente. Ogni voce dice `ok` oppure riporta l'errore reale. In più, se il server fallisce, l'app mostra in basso una striscia rossa con la causa tecnica (codice HTTP e messaggio). Questi due testi sono ciò che serve per individuare il problema. Gli errori compaiono anche nei log: *Netlify → Logs → Functions*.

Controlli tipici: variabili d'ambiente impostate **prima** dell'ultima pubblicazione; deploy completato senza errori nell'installazione di `@netlify/blobs`; stesso indirizzo del sito (non l'anteprima di un altro deploy).

## Limiti da conoscere

- **Tempo di lettura automatica su Netlify.** Le funzioni sincrone hanno un limite di durata (10 secondi sui piani base, configurabile fino a 26 su alcuni piani). Se la lettura di una locandina lo supera, compare un errore e si può usare «Compila a mano». Il valore `SAMPLE_TIMEOUT_MS` va tenuto sotto il limite del tuo piano.
- **Dimensione file:** circa 5 MB per locandina (limite di Netlify). Per la lettura le immagini vengono ridotte automaticamente.
- **Non provato dal vivo:** la pubblicazione su Netlify vera e propria e la lettura reale con l'API Anthropic (provate con un servizio simulato), la lettura dei PDF con pdf.js e i caratteri Google (nel mio ambiente non raggiungibili dal browser di prova).
- **Sicurezza:** una sola password condivisa, senza utenti separati; 5 tentativi errati bloccano l'accesso per 15 minuti (per istanza del server).
- L'archivio degli eventi passati è calcolato al momento della visualizzazione, non da un processo notturno: nulla viene spostato o cancellato.
