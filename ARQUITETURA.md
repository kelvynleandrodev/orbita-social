# Como funciona a arquitetura da Órbita (e das redes sociais em geral)

A **Órbita** foi feita com dois objetivos: ser uma rede social gostosa de usar **e** deixar os mecanismos internos visíveis. Enquanto você navega, clique em **Bastidores** para ver cada leitura, escrita e assinatura em tempo real acontecendo.

---

## 1. Visão geral das camadas

```
  [ Navegador / Celular ]
       │            │
       │ HTML/JS    │ Leituras, escritas e tempo real (direto, via HTTPS/WebSocket)
       ▼            ▼
  [ Servidor ]   [ Auth + Firestore + Regras de Segurança ]
  (Cloud Run)    (Identidade) (Banco)  (Porteiro no servidor)
```

- **Servidor fino (`server.js`)**: entrega apenas o HTML, CSS e JS. Ele não guarda estado em memória, por isso pode escalar de 0 para N instâncias sem perder nada.
- **Autenticação (Firebase Auth)**: prova quem é o usuário usando Google Sign-In e entrega um token assinado (JWT) que vai em todas as chamadas ao banco.
- **Banco orientado a documentos (Firestore)** + **Regras (`firestore.rules`)**: em vez de escrever dezenas de rotas REST só para checar *"esse usuário pode apagar este post?"*, o navegador fala direto com o banco e o **porteiro declarativo** no servidor valida cada operação antes de aceitá-la.

---

## 2. O modelo de dados (8 coleções planas)

| Coleção | Chave do documento | Papel na arquitetura |
|---|---|---|
| `users` | `{uid}` | Perfil público (nome, apelido, foto, bio). |
| `handles` | `{apelido}` | **Índice de unicidade**: garante que duas pessoas nunca registrem o mesmo `@apelido`. |
| `posts` | ID automático | Momentos publicados, com imagem comprimida, cor `aura` e cópia dos dados do autor. |
| `sparks` | `{postId}_{uid}` | **ID determinístico**: garante no máximo 1 faísca por pessoa em cada post sem transação cara. |
| `comments` | ID automático | Comentários de um post, ouvidos ao vivo com `onSnapshot`. |
| `follows` | `{seguidor}_{seguido}` | **Grafo social**: cada documento é uma aresta direcionada `A → B`. |
| `ecos` | ID automático | Fotos efêmeras; a consulta filtra `createdAt > agora - 24h`. |
| `notifications` | ID fixo ou automático | **Privado**: só o `recipientId` pode ler; qualquer autenticado pode criar (provando que `actorId == eu`). |

---

## 3. Sete decisões clássicas de redes sociais que você vê aqui

### A) Apelido único com escrita em lote (`writeBatch`)
Bancos NoSQL não têm `UNIQUE INDEX` nativo em campos arbitrários. O truque clássico é criar uma coleção auxiliar `handles/{apelido}` cuja própria **chave** é o apelido. Na criação do perfil (`createProfile` em `public/js/data.js`), gravamos `handles/{apelido}` e `users/{uid}` em um **lote atômico**: ou os dois existem, ou nenhum.

### B) Desnormalização (copiar dados para ler rápido)
Cada post guarda `authorHandle`, `authorName` e `authorPhoto`. Por quê?
Se um feed mostra 30 posts e precisasse buscar o perfil de cada autor separadamente, faria **1 + 30 leituras** (problema N+1). Copiando os dados no momento de publicar, o feed abre com **1 leitura**.
> **Trade-off**: se alguém mudar o nome no perfil, os posts antigos continuam com o nome da época (até um job em segundo plano atualizar). Em redes gigantes, esse trade-off quase sempre compensa.

### C) Montagem do feed: *Fan-out on Read* vs *Fan-out on Write*
Na Órbita usamos **fan-out na leitura** (`feedPosts` em `public/js/data.js`):
1. Lemos quem você segue (`follows` onde `followerId == você`).
2. Pedimos ao banco os posts mais recentes desses autores (`where('authorId', 'in', [...])`, fatiado em grupos de 30).
3. Mesclamos e ordenamos por data no aparelho.

- **Vantagem**: publicar é instantâneo (1 escrita), mesmo se você tiver 1 milhão de seguidores.
- **Como o Instagram escala além disso?** Usa um **modelo híbrido**:
  - Para contas comuns, faz **fan-out na escrita** (um worker copia o ID do post para a caixa de entrada/cache Redis de cada seguidor).
  - Para celebridades (milhões de seguidores), faz **fan-out na leitura** na hora de abrir o app, para não gerar milhões de escritas por foto.

### D) IDs determinísticos para idempotência (`{postId}_{uid}` e `{follower}_{following}`)
Em vez de gerar um ID aleatório para cada curtida ou "seguir" e depois ter que perguntar *"eu já curti isso?"* com uma busca, o próprio ID já responde em **O(1)**:
- Checar se você deu faísca = `GET sparks/{postId}_{meuUid}`.
- Curtir duas vezes por acidente = sobrescreve o mesmo documento (nunca duplica).

### E) Contagens com agregação no servidor (`getCountFromServer`)
Para saber quantas faíscas um post tem, não baixamos todos os documentos de `sparks`: pedimos ao servidor só o número (`count()`). Em escala ainda maior, redes mantêm **contadores distribuídos (sharded counters)** para evitar disputa de escrita quando um post viraliza.

### F) Tempo real (*push*) vs sob demanda (*pull*)
- **Feed e Explorar** usam **pull** (`getDocs`): você lê quando abre. Economiza conexões e bateria.
- **Comentários e Sinais** usam **push** (`onSnapshot`): o servidor mantém um canal aberto e empurra apenas as mudanças assim que acontecem.

### G) Mídia > 1 GB e armazenamento plugável (`public/js/storage.js`)
Em redes sociais de foto e vídeo, **nunca** se guarda um vídeo de 1 GB dentro do banco de dados nem se trafega o arquivo inteiro pelo servidor web (o Cloud Run tem limite de 32 MB por requisição HTTP e o Firestore limita documentos a 1 MB).

Na Órbita implementamos o padrão **Adaptador de Mídia Plugável** (`mediaProvider` + `mediaRef` + miniatura leve no Firestore):
1. **`inline` (fotos leves):** `public/js/image.js` redimensiona, aplica a "luz" em `<canvas>`, comprime e extrai a **aura**.
2. **`gdrive` (vídeos e originais > 1 GB, hoje 100% gratuito):** `public/js/storage.js` usa o **Google Drive Resumable Upload** enviando pedaços de **8 MiB** (`file.slice()`) direto do celular para a pasta `"Órbita — Fotos & Vídeos"` no Drive do autor (escopo mínimo `drive.file`). Se a internet oscilar no meio de um vídeo de 2 GB, ele consulta o último byte confirmado (`308 Resume Incomplete`) e retoma de onde parou — sem estourar a memória RAM do celular. No Firestore salvamos apenas a **capa (poster)**, duração, tamanho e `mediaRef` (`fileId`).
3. **`gcs` (escala futura sem downtime):** quando quiser migrar para **Google Cloud Storage + Cloud CDN + Transcoder**, basta implementar o adaptador `gcs` gerando *V4 Signed URLs* de upload retomável no backend. Como cada post guarda seu `mediaProvider`, posts antigos (`gdrive`) e novos (`gcs`) convivem no mesmo feed sem precisar migrar tudo de uma vez.

---

## 4. Segurança sem confiar no cliente

Qualquer pessoa pode abrir o DevTools e alterar o JavaScript do navegador. Por isso, **toda regra real mora em `firestore.rules`**:
- Você só cria posts/comentários/faíscas/follows assinando com o seu próprio `request.auth.uid`.
- Você só edita a legenda ou apaga posts que são seus.
- Você só lê notificações onde `recipientId == request.auth.uid`.
- Tamanhos máximos e formatos de campos (como `handle` e cor hexadecimal `#rrggbb`) são validados no servidor antes de gravar.

---

## 5. Experimentos para você fazer agora

1. Abra os **Bastidores** e dê **duplo toque** em uma foto → veja a escrita em `sparks/{postId}_{uid}`.
2. Abra o app em **duas abas** (ou no celular e no computador) no mesmo momento e comente em uma → veja a outra receber a novidade com etiqueta **EMPURRADO** sem recarregar a página.
3. Siga alguém e volte para **Sua órbita** → veja a consulta `in [...]` montando seu feed por *fan-out on read*.
4. Mude seu nome no perfil e olhe um post antigo → veja na prática o efeito da **desnormalização**.
