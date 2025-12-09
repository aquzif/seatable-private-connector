# seatable-private-connector

Prosty skrypt Node.js, który co minutę pobiera zapytania z `http://stpc.aquzif.com` i wrzuca je do wskazanej tabeli w SeaTable, a następnie oznacza je jako zaimportowane.

## Szybki start

1) Skopiuj `env.example` do `.env` i uzupełnij wartości (jeśli SeaTable działa po HTTP, ustaw `SEATABLE_BASE_URL` na `http://...`). Dla SeaTable 5.3+ korzystaj z gateway i nowego sposobu uzyskania tokena bazy z `ACCOUNT_TOKEN`.
2) Zainstaluj zależności: `npm install`.
3) Uruchom: `npm start` (harmonogram ruszy automatycznie).

Domyślnie cron to `* * * * *` (co minutę). Zmienisz to przez `CRON_EXPRESSION` w `.env`. The kolumny w tabeli SeaTable muszą nazywać się: `kwota_brutto`, `ocr_result`, `opis`.
