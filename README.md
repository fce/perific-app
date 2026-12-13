# Perific – ny mobilwebbapp

En enklare och snyggare app ovanpå Perifics eget API (`api.perific.com`), samma API som appnext.perific.com använder.
Ren HTML/CSS/JS utan byggsteg. Den kan installeras som app på hemskärmen (PWA).

## Innehåll
- **Hem:** förbrukning just nu, idag och igår, belastning per fas, elpris och laddboxens status.
- **Laddning:** status, Ladda nu, Pausa, Stoppa, kabellås, optiCharge (billigaste timmarna eller eget schema), solel, virtuell huvudsäkring och säkringar.
- **Elpriser:** igår, idag och imorgon, med billigaste timmarna.
- **Inställningar:** laddbox (namn, kabellås, RFID-krav, RFID-brickor, Easees lokala schema, delning), mätare (namn, tidszon, delning), larm, alla enheter, tema/elområde/moms, licenser, konto och lösenord.

API-detaljer finns i `../docs/api-spec.md`.

## Köra lokalt
```bash
python3 -m http.server 5173 --directory app
```
Öppna sedan http://localhost:5173.

## Installera på telefonen
För att kunna installeras måste appen ligga på en **https**-adress. Ladda upp mappen `app/` som statiska filer till en tjänst som GitHub Pages, Netlify eller Cloudflare Pages.
- **iPhone:** öppna adressen i Safari, välj Dela och sedan Lägg till på hemskärmen.
- **Android:** öppna adressen i Chrome, välj menyn ⋮ och sedan Installera app.

Inloggningen sparas lokalt i telefonen (localStorage). Ingen data passerar någon annan server än Perifics.
