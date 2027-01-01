# Arquitetura da Órbita — Rede Social por Grupos de Amigos

A **Órbita** foi projetada como uma rede social orientada a **grupos de amigos (abertos ou privados)** — onde cada pessoa pode criar e participar de vários grupos, ver todas as memórias reunidas em um **único feed com destaque de qual grupo é cada post**, e acompanhar nos **Bastidores** cada operação de banco e upload em tempo real.

---

## 1. Modelo de dados (10 coleções planas)

| Coleção | Chave | Papel na arquitetura |
|---|---|---|
| `users` | `{uid}` | Perfil público sem PII (`uid`, `handle`, `displayName`, `photoURL`, `bio`). |
| `handles` | `{apelido}` | Índice de unicidade de `@apelido` reservado em lote atômico com `users/{uid}`. |
| `groups` | ID automático | Grupos de amigos (`open` ou `private`), cor de destaque, `ownerId`, `memberIds`, `invitedEmails`, `inviteCode`. |
| `groupInvites` | `{inviteCode}` | Token aleatório de 16 caracteres para links de convite de WhatsApp (`#/convite/{code}`). |
| `groupJoins` | `{groupId}_{uid}` | Prova atômica gravada no mesmo `writeBatch` ao aceitar um link de convite de grupo privado. |
| `posts` | ID automático | Momentos (foto ou vídeo > 1 GB) vinculados a `groupId`, `groupName`, `groupColor`, `groupVisibility`. |
| `ecos` | ID automático | Fotos/vídeos de 24h vinculados a um grupo. |
| `sparks` | `{postId}_{uid}` | Faíscas (curtidas) idempotentes com escopo do grupo do post. |
| `comments` | ID automático | Comentários ao vivo (`onSnapshot`) com escopo do grupo do post. |
| `notifications` | ID determinístico | Sinais privados (`spark`, `comment`, `join`) legíveis apenas por `recipientId`. |

---

## 2. Como funciona o Feed Unificado por Grupos (*Fan-out por Grupo*)

Diferente de uma rede baseada em "seguir pessoas", na Órbita o seu feed (**Feed dos grupos**) é montado em paralelo a partir de **todos os grupos em que você é membro**:

1. O app mantém uma assinatura ao vivo (`onSnapshot`) em `groups` onde `memberIds array-contains seuUid`.
2. Para montar o feed, `feedGroupsPosts()` dispara **1 consulta segura por grupo** (`where('groupId', '==', gid), orderBy('createdAt', 'desc')`), usando o índice composto `(groupId ASC, createdAt DESC)`.
3. O cliente mescla os resultados de todos os grupos, ordena cronologicamente e destaca no topo de cada cartão a **faixa colorida do grupo** (`[● Nome do Grupo · Privado/Aberto]`).

**Por que 1 consulta por grupo em vez de um único `in [...]`?**
Porque nas regras de segurança do Firestore (`firestore.rules`), verificar se o usuário é membro de um grupo privado exige `get(/groups/$(groupId))` (máximo de 10 `get()` por consulta). Fazendo *fan-out* de 1 consulta por grupo, cada consulta faz apenas **1 `get()`** — funcionando mesmo se o usuário participar de dezenas de grupos privados e revogando o acesso instantaneamente se alguém sair ou for removido!

---

## 3. Segurança de Grupos Abertos vs. Privados

- **Grupos abertos (`visibility: 'open'`):** aparecem em **Explorar**, qualquer usuário autenticado pode ver as memórias e entrar em 1 clique.
- **Grupos privados (`visibility: 'private'`):**
  - Nunca aparecem em **Explorar** nem em buscas.
  - Posts, ecos, comentários e faíscas exigem `request.auth.uid in get(/groups/$(groupId)).data.memberIds`.
  - A visibilidade (`open` / `private`) é **imutável** após a criação para impedir vazamento de posts antigos por dessincronização.
  - **Convite por link (`#/convite/{code}`):** ninguém pode listar `groupInvites` de terceiros. Quem recebe o link de 16 caracteres envia um `writeBatch` atômico criando `groupJoins/{groupId}_{uid}` e adicionando seu UID em `groups/{groupId}.memberIds` — as regras validam a prova no servidor antes de aceitar!
  - **Convite por e-mail:** exige `request.auth.token.email_verified == true` e correspondência exata em `invitedEmails`.

---

## 4. Mídia > 1 GB com Armazenamento Plugável (`public/js/storage.js`)

- **`inline`:** fotos leves (< 20 MB) comprimidas no navegador (`<canvas>`), com 6 filtros ("Luzes") e extração da cor **aura**.
- **`gdrive` (vídeos e originais > 1 GB):** upload retomável em pedaços de **8 MiB** direto do celular para a pasta privada compartilhada no Google Drive (**sem link público aberto**), com player inline direto dentro do cartão no feed.
- **`gcs` (escala futura):** contrato pronto para migrar para Google Cloud Storage + CDN via V4 Signed URLs sem quebrar posts antigos do Drive.
