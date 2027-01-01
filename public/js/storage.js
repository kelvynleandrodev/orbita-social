// Camada de armazenamento plugável da Órbita (MediaStorage Adapter).
//
// Arquitetura preparada para escala:
// - Hoje:
//   1. 'inline': fotos leves comprimidas (< 620 KB) gravadas direto no documento.
//   2. 'gdrive': fotos originais grandes e vídeos (inclusive > 1 GB!) enviados em
//      pedaços retomáveis (Resumable Upload de 8 MB) direto do aparelho para a
//      pasta privada compartilhada da galera no Google Drive (sem link público
//      aberto — herda a privacidade da pasta!), salvando apenas o fileId + capa no Firestore.
// - Amanhã (migração sem downtime):
//   3. 'gcs': basta ativar o adaptador de Google Cloud Storage (V4 Signed URL + CDN)
//      implementando o mesmo contrato { upload(), getViewUrls(), remove() }.
//      Posts antigos ('gdrive') e novos ('gcs') continuam convivendo no mesmo feed.

import { fetchWorkspaceApi, getAccessToken, clearAccessToken } from './googleAuth.js';
import { logOp } from './trace.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_NAME = 'Órbita — Fotos & Vídeos';

// 8 MiB por pedaço (múltiplo obrigatório de 256 KiB no protocolo resumable do Google).
// Mantém o uso de RAM baixo mesmo ao enviar vídeos de 2 GB+ no celular.
export const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 4;

let sharedFolderId = '';
let cachedPersonalFolderId = null;

export function setSharedDriveFolderId(folderId) {
  sharedFolderId = (folderId || '').trim();
}

export function getSharedDriveFolderId() {
  return sharedFolderId;
}

export function formatBytes(bytes = 0) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2).replace('.', ',')} ${units[u]}`;
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function resetStorageSession() {
  cachedPersonalFolderId = null;
}

/** Resolve a pasta de destino: usa a pasta privada central configurada ou cria uma pasta pessoal. */
async function resolveTargetFolder() {
  if (sharedFolderId) return { folderId: sharedFolderId, isSharedPrivate: true };
  if (cachedPersonalFolderId) return { folderId: cachedPersonalFolderId, isSharedPrivate: false };
  const q = encodeURIComponent(
    `name = '${FOLDER_NAME.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const res = await fetchWorkspaceApi(`${DRIVE_API}/files?q=${q}&fields=files(id,name)&pageSize=1`);
  if (res.files?.length) {
    cachedPersonalFolderId = res.files[0].id;
    return { folderId: cachedPersonalFolderId, isSharedPrivate: false };
  }
  const created = await fetchWorkspaceApi(`${DRIVE_API}/files?fields=id`, {
    method: 'POST',
    body: JSON.stringify({
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  cachedPersonalFolderId = created.id;
  return { folderId: cachedPersonalFolderId, isSharedPrivate: false };
}

/** Consulta o último byte confirmado pelo Google Drive para retomar após queda de rede. */
async function queryResumeOffset(sessionUri, totalSize) {
  const res = await fetch(sessionUri, {
    method: 'PUT',
    headers: { 'Content-Range': `bytes */${totalSize}` },
  });
  if (res.status === 200 || res.status === 201) {
    return { done: true, file: await res.json() };
  }
  if (res.status === 308) {
    const range = res.headers.get('Range'); // ex.: "bytes=0-16777215"
    if (!range) return { done: false, offset: 0 };
    const m = range.match(/bytes=0-(\d+)/);
    return { done: false, offset: m ? Number(m[1]) + 1 : 0 };
  }
  throw new Error(`Sessão de upload interrompida (HTTP ${res.status}).`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Envia qualquer foto ou vídeo (inclusive > 1 GB!) em pedaços retomáveis de 8 MB
 * direto do navegador para o Google Drive, sem passar pelo servidor do app.
 *
 * Quando uma pasta privada central (sharedFolderId) está configurada, o arquivo é
 * gravado diretamente nela e herda a privacidade da pasta (nenhum link público é criado).
 */
export async function uploadToDrive(file, { onProgress, signal } = {}) {
  const totalSize = file.size;
  const mimeType = file.type || 'application/octet-stream';
  const tStart = performance.now();

  const token = await getAccessToken({ interactive: true });
  const { folderId, isSharedPrivate } = await resolveTargetFolder();

  logOp({
    kind: 'write',
    label: isSharedPrivate ? 'Iniciar upload na pasta privada (Drive)' : 'Iniciar upload retomável (Drive)',
    path: `drive/resumable · ${formatBytes(totalSize)}`,
    detail: `envio direto em pedaços de ${formatBytes(CHUNK_SIZE)} — sem passar pelo servidor`,
    ok: true,
  });

  // Passo 1: abre sessão de Resumable Upload no Google Drive
  const initRes = await fetch(`${DRIVE_UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size`, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(totalSize),
    },
    body: JSON.stringify({
      name: file.name || `orbita-${Date.now()}`,
      parents: [folderId],
    }),
  });

  if (initRes.status === 401) {
    clearAccessToken();
    throw new Error('401 Unauthorized: sua sessão do Google Drive expirou. Autorize novamente.');
  }
  if (isSharedPrivate && (initRes.status === 403 || initRes.status === 404)) {
    throw new Error(
      'Você ainda não tem permissão de Editor na pasta privada da galera no Google Drive. Peça ao administrador para compartilhar a pasta com o seu e-mail do Google.'
    );
  }
  if (!initRes.ok) {
    const txt = await initRes.text().catch(() => '');
    throw new Error(`Não foi possível iniciar o upload no Drive (${initRes.status}): ${txt.slice(0, 140)}`);
  }

  const sessionUri = initRes.headers.get('Location');
  if (!sessionUri) throw new Error('O Google Drive não retornou a URL da sessão de upload.');

  // Passo 2: envia os pedaços sequencialmente via file.slice() (constante em RAM)
  let offset = 0;
  let uploadedFile = null;
  const totalChunks = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE));
  let chunkNum = 0;

  while (offset < totalSize) {
    if (signal?.aborted) throw new Error('Upload cancelado.');
    const end = Math.min(offset + CHUNK_SIZE, totalSize);
    const chunk = file.slice(offset, end);
    chunkNum = Math.floor(offset / CHUNK_SIZE) + 1;

    let attempt = 0;
    while (true) {
      try {
        const putRes = await fetch(sessionUri, {
          method: 'PUT',
          signal,
          headers: {
            'Content-Type': mimeType,
            'Content-Range': `bytes ${offset}-${end - 1}/${totalSize}`,
          },
          body: chunk,
        });

        if (putRes.status === 200 || putRes.status === 201) {
          uploadedFile = await putRes.json();
          offset = totalSize;
          break;
        }
        if (putRes.status === 308) {
          const range = putRes.headers.get('Range');
          const m = range && range.match(/bytes=0-(\d+)/);
          offset = m ? Number(m[1]) + 1 : end;
          break;
        }
        if ((putRes.status >= 500 || putRes.status === 429) && attempt < MAX_CHUNK_RETRIES) {
          attempt++;
          await sleep(600 * Math.pow(2, attempt));
          const probe = await queryResumeOffset(sessionUri, totalSize);
          if (probe.done) {
            uploadedFile = probe.file;
            offset = totalSize;
            break;
          }
          offset = probe.offset;
          break;
        }
        if (putRes.status === 401) {
          clearAccessToken();
          throw new Error('401 Unauthorized: sessão do Google Drive expirou durante o envio.');
        }
        throw new Error(`Falha ao enviar pedaço ${chunkNum}/${totalChunks} (HTTP ${putRes.status}).`);
      } catch (err) {
        if (signal?.aborted) throw new Error('Upload cancelado.');
        if (attempt < MAX_CHUNK_RETRIES && !/Unauthorized|cancelado/i.test(err.message)) {
          attempt++;
          await sleep(800 * Math.pow(2, attempt));
          try {
            const probe = await queryResumeOffset(sessionUri, totalSize);
            if (probe.done) {
              uploadedFile = probe.file;
              offset = totalSize;
              break;
            }
            offset = probe.offset;
            break;
          } catch {
            // tenta reenviar o mesmo pedaço
          }
        } else {
          throw err;
        }
      }
    }

    const elapsedSec = Math.max(0.2, (performance.now() - tStart) / 1000);
    onProgress?.({
      loaded: offset,
      total: totalSize,
      percent: Math.min(100, Math.round((offset / totalSize) * 100)),
      chunk: chunkNum,
      totalChunks,
      speedMBs: offset / (1024 * 1024) / elapsedSec,
    });
  }

  if (!uploadedFile?.id) throw new Error('Upload terminou sem ID do arquivo no Drive.');

  // Passo 3: se for pasta pessoal (sem pasta privada compartilhada), libera leitura por link;
  // se for a pasta privada da galera, mantém 100% privado herdando quem tem acesso à pasta!
  if (!isSharedPrivate) {
    await fetchWorkspaceApi(`${DRIVE_API}/files/${encodeURIComponent(uploadedFile.id)}/permissions`, {
      method: 'POST',
      body: JSON.stringify({ role: 'reader', type: 'anyone' }),
    });
  }

  const totalMs = Math.round(performance.now() - tStart);
  logOp({
    kind: 'write',
    label: isSharedPrivate ? 'Mídia salva na pasta privada (Drive)' : 'Mídia salva no Google Drive',
    path: `drive/files/${uploadedFile.id}`,
    detail: isSharedPrivate
      ? `${formatBytes(totalSize)} em ${totalChunks} pedaço(s) · privado para o grupo da pasta`
      : `${formatBytes(totalSize)} em ${totalChunks} pedaço(s) · leitura por link ativa`,
    ms: totalMs,
    ok: true,
  });

  return {
    provider: 'gdrive',
    mediaRef: uploadedFile.id,
    mediaMime: mimeType,
    mediaSize: totalSize,
  };
}

/** Move um arquivo criado pela Órbita para a lixeira do Google Drive (chamado apenas após confirmação). */
export async function trashDriveFile(fileId) {
  await fetchWorkspaceApi(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
    method: 'PATCH',
    body: JSON.stringify({ trashed: true }),
  });
  logOp({
    kind: 'write',
    label: 'Mover mídia para lixeira (Drive)',
    path: `drive/files/${fileId}`,
    detail: 'arquivo enviado para a lixeira do Google Drive',
    ok: true,
  });
}

/** Resolve URLs de visualização/player de forma independente do provedor de mídia. */
export function resolveMediaUrls(post) {
  const provider = post.mediaProvider || 'inline';
  const ref = post.mediaRef || '';
  if (provider === 'gdrive' && ref) {
    const id = encodeURIComponent(ref);
    return {
      provider,
      previewEmbedUrl: `https://drive.google.com/file/d/${id}/preview`,
      originalUrl: `https://drive.google.com/file/d/${id}/view`,
      downloadUrl: `https://drive.google.com/uc?export=view&id=${id}`,
    };
  }
  if (provider === 'gcs' && ref) {
    // Contrato pronto para futura migração para Cloud Storage + Cloud CDN
    return {
      provider,
      previewEmbedUrl: ref,
      originalUrl: ref,
      downloadUrl: ref,
    };
  }
  return { provider: 'inline', previewEmbedUrl: '', originalUrl: '', downloadUrl: '' };
}
