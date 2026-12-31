# Órbita

Uma rede social visual inspirada no universo de fotos — com identidade própria (**papel quente + cor de aura extraída de cada foto**), **faíscas**, **ecos de 24h**, **comentários ao vivo** e o painel **Bastidores**, que mostra em tempo real cada leitura, escrita e conexão aberta no banco de dados.

Feita para você usar no celular/computador e estudar na prática como funciona a arquitetura de redes sociais.

## Leia a arquitetura

Veja o guia completo em [ARQUITETURA.md](./ARQUITETURA.md) para entender:
- Modelo de dados (8 coleções planas + unicidade de `@apelido` via `writeBatch`)
- *Fan-out on Read* vs *Fan-out on Write* (como o Instagram escala o feed)
- Desnormalização e seus trade-offs
- IDs determinísticos (`{postId}_{uid}` e `{followerId}_{followingId}`)
- Agregações `count()` no servidor vs contadores distribuídos
- *Pull* (`getDocs`) vs *Push* em tempo real (`onSnapshot`)
- Pipeline de imagem no navegador (`<canvas>` + extração da cor `aura`)
- Regras declarativas de segurança no servidor (`firestore.rules`)

## Rodando localmente

```bash
npm install
npm start
```

Abra `http://localhost:8080`.
