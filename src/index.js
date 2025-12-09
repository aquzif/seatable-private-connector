import axios from 'axios';
import cron from 'node-cron';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
dotenv.config();

const {
  STPC_BASE_URL = 'http://stpc.aquzif.com',
  STPC_TOKEN,
  SEATABLE_BASE_URL,
  ACCOUNT_TOKEN,
  API_TOKEN,
  WORKSPACE_ID,
  BASE_NAME,
  SEATABLE_TABLE_NAME,
  // domyślne ścieżki pod Gateway (SeaTable 5.3+)
  SEATABLE_API_ACCOUNT_PATH = '/api-gateway/api/v2.1/dtable/access-token/?exp=3d/',
  SEATABLE_API_ROWS_PATH_TEMPLATE = '/api-gateway/dtable-server/api/v2/dtables/{base_uuid}/rows/',
  SEATABLE_UPLOAD_LINK_PATH_TEMPLATE = '/api/v2.1/dtable/app-upload-link/',
  CRON_EXPRESSION = '* * * * *',
  REQUEST_TIMEOUT_MS = '10000'
} = process.env;

const REQUIRED_ENV = [
  'STPC_TOKEN',
  'SEATABLE_BASE_URL',
  'ACCOUNT_TOKEN',
  'WORKSPACE_ID',
  'BASE_NAME',
  'SEATABLE_TABLE_NAME'
];

const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Brak zmiennych środowiskowych w .env: ${missing.join(', ')}`);
}

const timeout = Number.isFinite(Number(REQUEST_TIMEOUT_MS))
  ? Number(REQUEST_TIMEOUT_MS)
  : 10000;

function normalizeBaseUrl(url) {
  if (!url) return '';
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }
  // jeśli użytkownik podał host bez protokołu, wymuś HTTP (bez 443)
  return `http://${trimmed.replace(/\/+$/, '')}`;
}

const stpcClient = axios.create({
  baseURL: normalizeBaseUrl(STPC_BASE_URL),
  timeout
});

const seatableClient = axios.create({
  baseURL: normalizeBaseUrl(SEATABLE_BASE_URL),
  timeout,
});

function joinUrl(base, path) {
  return `${normalizeBaseUrl(base)}/${(path || '').replace(/^\/+/, '')}`;
}

function fillBaseUuid(pathTemplate, baseUuid) {
  return (pathTemplate || '').replace('{base_uuid}', baseUuid);
}


async function fetchBaseAccessToken() {
  const url = `${SEATABLE_BASE_URL}api/v2.1/dtable/app-access-token/?exp=3d`;



  const response = await seatableClient.get(
    url,
    {
      headers: { Authorization: `Bearer 51a6f03c8a2eeaa5597dc105f343af5bc51efb46` }
    }
  );

  const { access_token: accessToken, dtable_uuid: baseUuid } = response.data || {};
  if (!accessToken || !baseUuid) {
    throw new Error('Brak access_token lub dtable_uuid w odpowiedzi SeaTable.');
  }

  return { accessToken, baseUuid };
}

async function getUploadLink() {
  const path = SEATABLE_UPLOAD_LINK_PATH_TEMPLATE;
  const url = joinUrl(SEATABLE_BASE_URL, path);
  
  const response = await seatableClient.get(url, {
    headers: {
      Authorization: `Bearer ${API_TOKEN}`
    }
  });
  console.log('Upload link: ', response.data);
  return response.data;
}



async function getRowsEndpointWithToken() {
  const { accessToken, baseUuid } = await fetchBaseAccessToken();
  const path = fillBaseUuid(SEATABLE_API_ROWS_PATH_TEMPLATE, baseUuid);
  console.log(path);
  const url = joinUrl(SEATABLE_BASE_URL, path);
  const client = axios.create({
    baseURL: '',
    timeout,
    headers: {
      Authorization: `Token ${accessToken}`
    }
  });
  return { url, client };
}

let isRunning = false;

async function fetchPendingRequests() {
  console.log('Fetching pending requests from STPC...');
  const response = await stpcClient.get('/api/requests?token=' + STPC_TOKEN);

  if (!Array.isArray(response.data)) {
    throw new Error('Nieprawidłowa odpowiedź z API STPC (oczekiwano tablicy).');
  }
  return response.data.filter((item) => item.status === 'ready');
}

async function insertIntoSeaTable(entry, imageToInsert) {
  const { url, client } = await getRowsEndpointWithToken();

  const payload = {
    table_name: SEATABLE_TABLE_NAME,
    rows: [
      {
        "Cena w PLN": entry.kwota_brutto,
        "Informacje o fakturze": entry.ocr_result,
        "Opis": entry.opis,
        "Dokument": imageToInsert
      }
    ]
  };

  console.log('INSERT PAYLOAD: ', payload,imageToInsert);

  let res = await client.post(url, payload);
  console.log('INSERT RES: ',res.data);
}

async function downloadImage(imageUrl, tempFilePath) {
  //download image to temp folder, use fetch
  const response = await fetch(imageUrl);
  const blob = await response.blob();
  const arrayBuffer = await blob.arrayBuffer();
  fs.writeFileSync(tempFilePath, Buffer.from(arrayBuffer));
  console.log('Image saved to: ', tempFilePath);
  return tempFilePath;
}

async function uploadImage(uploadLink, formData) {
  //upload image to upload link
  console.log('Uploading image to: ', uploadLink);
  const response = await fetch(uploadLink + "?ret-json=1", {
    method: "POST",
    body: formData,
  });
  console.log('Image uploaded to: ', response.url);
  let json  = await response.json();
  console.log('Response: ', json);
  return json;
}

async function markAsImported(requestId) {
  await stpcClient.get(`/api/requests/${requestId}/imported`, {
    params: { token: STPC_TOKEN }
  });
}

async function processRequests() {
  if (isRunning) {
    console.log('Poprzednie zadanie nadal trwa – pomijam tę iterację.');
    return;
  }

  isRunning = true;
  try {
    const pending = await fetchPendingRequests();
    if (!pending.length) {
      console.log('Brak nowych zapytań do przetworzenia.');
      return;
    }

    console.log(`Przetwarzanie ${pending.length} zapytania/zapytań...`);

    for (const entry of pending) {
      const imageToInsert = [];
      for(let image of entry.images){
        const uploadLink = await getUploadLink();
        console.log('Upload link: ', uploadLink);


        let imageUrl = joinUrl(STPC_BASE_URL, '/storage/'+image);
        console.log('Image URL: ', imageUrl);

        //save image to _temp folder
        const tempFolder = './_temp';
        const tempFilePath = path.join(tempFolder, image);
        //download image to temp folder
        let imagePath = await downloadImage(imageUrl, tempFilePath);
        //upload image to upload link

        const file = fs.readFileSync(imagePath);
        const imageName = image.split('/').pop();


        const formData = new FormData();
        formData.append("parent_dir", uploadLink.parent_path);
        formData.append("file", new Blob([file.buffer]), imageName);
        formData.append('relative_path', uploadLink.img_relative_path);

        const uploadResponse = await uploadImage(uploadLink.upload_link, formData);
        const relativeImageURL = `/workspace/${WORKSPACE_ID}${uploadLink.parent_path}/${uploadLink.img_relative_path}/${encodeURIComponent(uploadResponse[0].name)}`;
        console.log('Relative image URL: ', relativeImageURL);
        imageToInsert.push(
          joinUrl(SEATABLE_BASE_URL, relativeImageURL)
        );


      }
      try {
        await insertIntoSeaTable(entry, imageToInsert);
        
        //await markAsImported(entry.id);
        console.log(`Zaimportowano i oznaczono zapytanie ID=${entry.id}.`);
      } catch (err) {
        console.error(
          `Błąd podczas obsługi zapytania ID=${entry.id}:`,
          err?.response?.data || err.message
        );
      }
    }
  } catch (err) {
    console.error(
      'Błąd głównej pętli pobierania/insertu:',
      err?.response?.data || err.message
    );
  } finally {
    isRunning = false;
  }
}

console.log(
  `Uruchamiam harmonogram z CRON="${CRON_EXPRESSION}" (domyślnie co minutę).`
);
processRequests();
cron.schedule(CRON_EXPRESSION, processRequests);

