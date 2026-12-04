# Flow Content Hub — Plano de ação da auditoria

Revisão de 4 de dezembro de 2026 · Commit `7873e11`

O plano retoma os quatro eixos das auditorias anteriores — arquitetura, ciclo de vida, desempenho e falhas críticas — e fundamenta cada proposta no código atual. As conclusões completas dessas conversas estavam indisponíveis nesta sessão. A revisão foi estática. Os impactos de desempenho são hipóteses a medir e o volume dos catálogos permanece por confirmar.

**Contexto de produção confirmado.** A aplicação corre na **Vercel (`VERCEL=1`)**, ou seja, em ambiente serverless multi-instância, sem loop Node persistente (`startJobLoop()` em `src/lib/jobs/loop.ts` termina de imediato quando `VERCEL=1`) e com `/tmp` efémero. Ainda não está confirmado se existem consumidores externos de `/api/drive/zips`, do `POST /api/drive/press-kit`, do protótipo estático (`START_DEMO_WINDOWS.bat`, `START_DEMO_MAC_LINUX.sh`, `index.html`, `app.js`) ou da subcoleção `users/{uid}/drive_downloads`. Por isso, **não** devem ser apagados nesta fase — devem apenas ser protegidos e marcados como **"validar logs da Vercel antes de remover"**.

A aplicação ativa usa Next.js App Router, Firebase Auth e Firestore, Google Drive para os ficheiros e Google Calendar para Content Day. O percurso autenticado atravessa `src/app/(app)/layout.tsx`, resolve a conta e a pasta, lê o índice em `src/lib/library-index/store.ts` e disponibiliza os dados através de `src/components/shell/AppFrame.tsx`. Os trabalhos de sincronização passam por `src/instrumentation.ts` e `src/lib/jobs/loop.ts`. O protótipo estático tem arranque próprio, enquanto `HubPreview` é usado pela landing pública.

**Ordem de execução.** Os itens **3.1, 3.2 e 3.7 são P0** e pertencem à fase estrutural pelo seu âmbito. Devem começar antes das otimizações que alteram o acesso à biblioteca, em paralelo com os ganhos rápidos. A autorização efetiva, a proteção atómica de administradores e a revogação devem ser verificadas antes de disponibilizar novas funcionalidades que sirvam ficheiros ou alterem contas. Os restantes itens estão ordenados dentro de cada fase.

**Validação transversal.** Usar um ambiente de teste com duas contas de cliente, uma conta administrativa e uma pasta de Drive e calendário de teste. Medir a mesma conta com cache fria e quente e com rede/CPU limitadas. Guardar pedidos e bytes transferidos, tempo até à navegação utilizável e até à primeira grelha preenchida, leituras Firestore e chamadas Drive. Repetir após cada alteração. Para os controlos de acesso, validar também a resposta efetiva do servidor e o conteúdo recebido.

## Fase 1 — Ganhos rápidos de alto impacto

### 1.1 — Retirar o prefetch global de ficheiros

- **Objetivo.** Limitar o aquecimento aos ecrãs de navegação de media e aos itens próximos da área visível. `LibraryPrefetch` é montado no `AppFrame` e pode pedir 24 miniaturas, 8 pré-visualizações e 2 prefixos de vídeo mesmo em Settings ou Guides. Evitar pedir em paralelo a mesma miniatura que a grelha já está a carregar, reservar o vídeo para intenção do utilizador e limitar o registo de URLs aquecidos.
- **Ficheiros.** `src/components/shell/AppFrame.tsx`, `src/components/media/LibraryPrefetch.tsx`, `src/components/media/MediaThumb.tsx`.
- **Risco de regressão.** Baixo. O primeiro acesso a uma pré-visualização pode perder o benefício do aquecimento.
- **Teste manual.** Com cache fria e a rede limitada, abrir Home, Guides e Settings e verificar que só são pedidos os ficheiros usados pelo ecrã. Em My Content, abrir uma fotografia e um vídeo, mudar de rota durante o carregamento e confirmar cancelamento dos pedidos especulativos e reprodução normal.

### 1.2 — Evitar refrescamentos redundantes ao ler notificações

- **Objetivo.** Fazer um único pedido por abertura enquanto a marcação estiver em curso. A ação já grava no Firestore e o provider atualiza o estado local antes de chamar `router.refresh()`. Remover esse refresh do fluxo de sucesso e distinguir recusa do servidor de sucesso efetivo.
- **Ficheiros.** `src/state/Notifications.tsx`, `src/lib/notifications/actions.ts`, `src/components/feedback/NotificationPopover.tsx`.
- **Risco de regressão.** Baixo.
- **Teste manual.** Abrir e fechar rapidamente o popover com avisos por ler. Confirmar uma ação e ausência de refresh da biblioteca. Recarregar a página para verificar persistência. Repetir com a sessão expirada e confirmar que o estado permite nova tentativa.

### 1.3 — Retirar do dashboard e do registo a organização automática de pastas do Drive

- **Objetivo.** Remover `organizeClientFolders` de `AdminPage` (`src/app/(app)/admin/page.tsx:8,22-26`), onde é agendado em `after()` por entrada em `/admin`, e também do fluxo de registo (`src/lib/auth/register.ts:49`, via `createClientDriveFolder` em `src/lib/drive/owner.ts:46`). Em ambiente multi-instância (`VERCEL=1`), `cachedNest` (`src/lib/drive/owner.ts:31,64-70`) só evita repetição dentro da mesma instância; além disso, `nestClientFolders` (`src/lib/drive/owner.ts:219-235`) move qualquer pasta pertencente ao owner dentro de `Content Hub` que não seja `Clients`, arriscando mover pastas não-cliente e atrasando o registo de novos utilizadores. Confirmar primeiro que as pastas existentes estão na estrutura esperada e deixar `organizeClientFolders` apenas como script ou ação manual explícita.
- **Ficheiros.** `src/app/(app)/admin/page.tsx`, `src/lib/auth/register.ts`, `src/lib/drive/owner.ts`.
- **Risco de regressão.** Baixo após validar a estrutura das pastas.
- **Teste manual.** Abrir Admin várias vezes e após reinício, verificando que essas visitas já não reorganizam pastas. Criar uma conta de teste e confirmar que o registo não executa `organizeClientFolders`, que a nova pasta fica diretamente em `Clients`, que uma conta antiga continua a ver os seus ficheiros e que a administração consegue publicar uma coleção.

### 1.4 — Proteger as entradas ZIP/press-kit assíncronas legadas (validar logs da Vercel antes de remover)

- **Objetivo.** Manter protegidas as rotas legadas `/api/drive/zips`, `/api/drive/zips/[jobId]` e `POST /api/drive/press-kit` até confirmar nos logs da Vercel que não há tráfego externo. A UI usa `/api/drive/download-zip` para ZIP e `GET /api/drive/press-kit` para kit de imprensa. As rotas `/api/drive/zips` e `POST /api/drive/press-kit` não têm chamadores internos e na Vercel (`VERCEL=1`) não agendam drenagem automática do job em fila (`enqueueJob` sem `after(() => drainJob(jobId))` nem loop persistente). Aplicar a política de acesso do item 3.1 às entradas legadas (exigir autorização atual e recusar quando `filterVisibleFileIds` devolver `null` em `/api/drive/zips`, validar visibilidade/embargo em `POST /api/drive/press-kit`) e marcar `/api/drive/zips`, `POST /api/drive/press-kit` e os tipos/trabalhos associados para eventual remoção apenas após validação dos logs da Vercel.
- **Ficheiros.** `src/app/api/drive/zips/route.ts`, `src/app/api/drive/zips/[jobId]/route.ts`, `src/app/api/drive/press-kit/route.ts:85-112`, `src/lib/jobs/queue.ts`, `src/lib/jobs/loop.ts`, `src/lib/jobs/zip.ts`, `src/lib/jobs/press-kit.ts`. Verificar logs de produção e trabalhos pendentes antes de remover.
- **Risco de regressão.** Baixo: preserva compatibilidade para eventuais consumidores externos enquanto fecha a brecha de autorização.
- **Teste manual.** Em teste, descarregar múltiplos ficheiros, uma coleção partilhada e um kit de imprensa pela UI normal. Confirmar que pedidos diretos a `POST /api/drive/zips` e `POST /api/drive/press-kit` respeitam exatamente a política de acesso do item 3.1 (sessão, pertença, publicação e embargo).

### 1.5 — Remover a exportação `db()` sem uso em `src/lib/firebase.ts`

- **Objetivo.** Eliminar a importação e exportação sem uso de `firebase/firestore` (`getFirestore`, `dbSingleton` e `db()`, linhas 3, 15 e 29–32) em `src/lib/firebase.ts`. Pesquisa em `src/` confirma que apenas `auth()` é importado no código cliente (`SessionKeeper.tsx`, `LoginScreen.tsx`, `ResetPasswordScreen.tsx`, `browser-session.ts`), pelo que remover `db()` reduz o bundle JavaScript cliente sem impacto funcional.
- **Ficheiros.** `src/lib/firebase.ts`.
- **Risco de regressão.** Muito baixo após confirmar ausência de consumidores em `src/` e `tests/`.
- **Teste manual.** Compilar a aplicação (`npm run build`), comparar o tamanho dos chunks cliente das rotas `/login`, `/reset-password` e `(app)`, e validar login, sessão e reset de palavra-passe.

### 1.6 — Impedir fallback para fotografia original nas miniaturas

- **Objetivo.** Nunca servir fotografias originais de vários MB quando o Google Drive não devolve miniatura. Atualmente, em `src/app/api/drive/files/[fileId]/thumbnail/route.ts:37-62`, quando `gridThumbnailFromLink` falha, chama `thumbnailForKnownFile(fileId)`, que por sua vez chama `thumbnailFromMeta` (`src/lib/drive/client.ts:359-367,393-406`) e faz fallback para `originalMedia(meta.id)` (`client.ts:401`). Na rota de miniatura, `bytes` é lido na totalidade para memória (`arrayBuffer()`, linha 43) e devolvido ao navegador mesmo acima de `MAX_STORED_THUMB_BYTES` (400 KB). Remover o fallback para `originalMedia` nos caminhos de miniatura (`thumbnailFromMeta` / `thumbnailForKnownFile` / `thumbnailClientFile` em `src/lib/drive/client.ts:346-406`), devolvendo o placeholder (e agendando `warm-thumbnails`) quando o Drive não fornecer miniatura.
- **Ficheiros.** `src/app/api/drive/files/[fileId]/thumbnail/route.ts`, `src/lib/drive/client.ts`.
- **Risco de regressão.** Baixo. Ficheiros recém-carregados sem miniatura gerada no Drive mostram temporariamente o placeholder em vez de descarregarem o ficheiro original.
- **Teste manual.** Simular `thumbnailLink` ausente ou expirado para uma fotografia de grande dimensão e confirmar que `/api/drive/files/[fileId]/thumbnail` devolve o placeholder (`X-Flow-Thumb: preparing`) com resposta leve, sem transferir o ficheiro original.

## Fase 2 — Otimização da experiência do utilizador comum

### 2.1 — Tirar a biblioteca do caminho crítico da navegação

- **Objetivo.** Disponibilizar sessão e navegação sem aguardar catálogo e notificações. Em `AccountLibrary`, o layout espera por ambos antes de renderizar os filhos, mesmo em páginas que dispensam o catálogo. Pedir um resumo para Home, carregar dados completos só nas vistas que deles precisam e isolar a leitura de notificações da renderização principal.
- **Ficheiros.** `src/app/(app)/layout.tsx`, `src/components/shell/AppFrame.tsx`, `src/state/Catalog.tsx`, `src/state/Notifications.tsx`, `src/app/(app)/home/page.tsx`, `src/components/screens/HomeScreen.tsx`, `src/app/(app)/content/page.tsx`, `src/app/(app)/collections/page.tsx`, `src/app/(app)/collection/[slug]/page.tsx`, `src/app/(app)/asset/[id]/page.tsx`.
- **Risco de regressão.** Médio.
- **Teste manual.** Com Firestore lento, abrir diretamente Guides, Settings e Content Day. Verificar que ficam utilizáveis independentemente da biblioteca. Abrir Home, coleção e asset por URL direta e depois pela navegação. Confirmar favoritos, notificações, estados vazios e separação entre conta normal e pré-visualização administrativa.

### 2.2 — Reduzir dados e trabalho no ecrã My Content

- **Objetivo.** Paginar com ordenação estável e devolver apenas os campos usados na grelha/lista. `ContentScreen` já limita os elementos inicialmente montados, mas recebe o catálogo inteiro e `filteredMedia` pesquisa e ordena esse conjunto no cliente. Manter pesquisa e filtros sobre todo o catálogo para que a paginação não esconda resultados. Considerar virtualização só se o perfil mostrar custo nos elementos acumulados ao navegar.
- **Ficheiros.** `src/app/(app)/content/page.tsx`, `src/components/screens/ContentScreen.tsx`, `src/lib/library.ts`, `src/state/Catalog.tsx`, `src/lib/drive/library.ts`, `src/lib/library-index/store.ts`, `src/lib/useProgressiveCount.ts`.
- **Risco de regressão.** Médio. Ordenação, pesquisa e seleção atravessam limites de página.
- **Teste manual.** Num catálogo grande com resultados conhecidos, alternar grelha/lista, combinar texto, tags, ano e formato, mudar ordem e avançar várias páginas. Verificar que um ficheiro fora da primeira página aparece na pesquisa e que seleção, favoritos e download em lote continuam corretos. Comparar payload inicial e fluidez de digitação em CPU limitada.

### 2.3 — Substituir refreshes completos por estado da sincronização

- **Objetivo.** `LibraryRefresh` usa `router.refresh()` em sequência e na retoma da visibilidade. Consultar apenas o estado da preparação, com um pedido em curso, cancelamento e recuo entre tentativas. Refrescar o catálogo quando há uma nova versão ou apresentar falha recuperável quando o trabalho termina em erro.
- **Ficheiros.** `src/components/shell/LibraryRefresh.tsx`, `src/app/(app)/layout.tsx`, `src/lib/drive/library.ts`, `src/lib/jobs/queue.ts`. Nova rota proposta em `src/app/api/library/status/route.ts`, com acesso limitado à conta efetiva.
- **Risco de regressão.** Médio.
- **Teste manual.** Abrir uma conta ainda sem índice em duas abas, alternar a visibilidade e simular uma falha transitória. Confirmar interrupção do polling na aba oculta, ausência de refreshes concorrentes, transição para grelha quando pronta e erro recuperável quando o trabalho falha.

### 2.4 — Reduzir o custo do dashboard e das consultas da fila

- **Objetivo.** Separar listagem paginada de contas do detalhe das respetivas coleções. `loadAdminOverview` lê um índice por conta com pasta e pode listar o Drive para várias contas sem índice. Em `claimJob`, aplicar tempo elegível, ordenação e limite na consulta para que documentos futuros não ocupem a janela antes do filtro em memória. Validar os índices compostos necessários para `status + runAt` e `status + leaseUntil`.
- **Ficheiros.** `src/app/(app)/admin/page.tsx`, `src/lib/admin/overview.ts`, `src/components/screens/AdminScreen.tsx`, `src/lib/jobs/queue.ts`, `firestore.indexes.json`.
- **Risco de regressão.** Médio.
- **Teste manual.** Abrir Admin com muitas contas, algumas sem índice, e comparar chamadas Drive/Firestore antes e depois. Abrir coleções, pedidos e conta de uma página posterior. Emular mais de 50 trabalhos agendados para o futuro e confirmar que um trabalho já elegível é tratado e que um trabalho com lease expirado é recuperado. Validar os índices também em staging.

### 2.5 — Adiar o custo da pré-visualização, imagens e agenda na landing pública

- **Objetivo.** Renderizar uma imagem inicial com dimensões reservadas e carregar o módulo interativo `HubPreview` quando houver intenção ou capacidade disponível. Adicionar carregamento diferido (`loading="lazy"` e `decoding="async"`) às imagens abaixo da dobra na landing e na pré-visualização: em `LandingScreen.tsx` (as 3 imagens de funcionalidades em `205, 216, 227` e a assinatura Algarve 2030 em `461`) e em `HubPreview.tsx` (imagens iniciais em `440`, `504`, `525`, `580`, `603`, perfazendo as 7 imagens iniciais da landing/pré-visualização sem lazy loading). Adiar também o `fetch` de 12 meses de disponibilidade (`/api/content-day/availability`) em `ContentDayBooking.tsx:91-116` até o bloco entrar no viewport (ex. `IntersectionObserver`), evitando chamadas ao Google Calendar em visitas que não descem até à agenda. Otimizar `lisbonOffset` em `src/lib/calendar/content-day.ts:148-162`, elevando `new Intl.DateTimeFormat(...)` para constante de módulo em vez de o instanciar por cada dia e janela no loop de `busyContentDayKeys` (`52-58`). Avaliar ainda um poster no vídeo da barra lateral (`Sidebar.tsx`, ~262 kB; o exemplo de reel tem ~3,1 MB no disco).
- **Ficheiros.** `src/components/screens/LandingScreen.tsx`, `src/components/screens/HubPreview.tsx`, `src/components/content-day/ContentDayBooking.tsx`, `src/lib/calendar/content-day.ts`, `src/components/shell/Sidebar.tsx`, `src/components/screens/day-landing.css`, `e2e/public.spec.ts` (teste existente a atualizar/alargar).
- **Risco de regressão.** Baixo.
- **Teste manual.** Em telemóvel e desktop, com rede limitada e movimento reduzido, confirmar que os botões principais são utilizáveis cedo, que o layout se mantém estável e que as imagens e o pedido `/api/content-day/availability` só disparam ao aproximar do viewport. Confirmar que o demo, a agenda e a reprodução explícita funcionam e atualizar `e2e/public.spec.ts` para validar o comportamento.

### 2.6 — Corrigir e otimizar a pesquisa com gralhas na biblioteca

- **Objetivo.** Corrigir a pesquisa aproximada em `src/lib/library.ts` (`filteredMedia:31-79`, `searchText:81-85`, `textScore:105-121`, `tokenScore:123-129`, `editDistance:131-143`). Atualmente, `split(/[^a-z0-9]+/)` parte palavras portuguesas com acentos/cedilhas porque não normaliza diacríticos (`NFD`), re-tokeniza todo o catálogo a cada tecla, usa um limiar de fallback `0.25` demasiado permissivo e calcula distância de edição Levenshtein completa sem suporte a transposições (Damerau-Levenshtein) nem corte antecipado. Normalizar diacríticos antes de tokenizar, pré-indexar tokens por item ou pesquisa, rever limiares e suportar gralhas comuns sem degradar a ordenação.
- **Ficheiros.** `src/lib/library.ts`. Novo teste unitário proposto em `tests/library-search.test.ts`.
- **Risco de regressão.** Baixo.
- **Teste manual.** Pesquisar termos com acentos (com e sem acentuação), palavras com 1–2 gralhas ou letras trocadas, e pesquisas sem correspondência; confirmar relevância, tempo de resposta em catálogo grande e ordenação.

## Fase 3 — Correções estruturais e estabilização

### 3.1 — Aplicar a política de acesso mesmo com o índice indisponível · P0

- **Objetivo.** Garantir que o acesso exige sessão ou token válido, pertença à conta ou coleção e visibilidade atual. O download individual só recusa o estado `hidden` e o ZIP continua quando `filterVisibleFileIds` devolve `null`. A verificação de pertença à pasta do Drive não determina publicação nem embargo. Em caso de índice ausente ou desatualizado, consultar a fonte autorizativa ou recusar temporariamente. Aplicar a mesma decisão antes de servir bytes, devolver 304 ou gerar um arquivo, incluindo nas rotas legadas `/api/drive/zips` (`src/app/api/drive/zips/route.ts:36-42`) e `POST /api/drive/press-kit` (`src/app/api/drive/press-kit/route.ts:85-112`) enquanto não se confirma nos logs da Vercel se têm utilização externa.
- **Ficheiros.** `src/lib/drive/library.ts`, `src/lib/drive/publish.ts`, `src/lib/drive/tags.ts`, `src/lib/share/media.ts`, `src/app/api/drive/files/[fileId]/route.ts`, `src/app/api/drive/files/[fileId]/preview/route.ts`, `src/app/api/drive/files/[fileId]/stream/route.ts`, `src/app/api/drive/files/[fileId]/thumbnail/route.ts`, `src/app/api/drive/download-zip/route.ts`, `src/app/api/drive/press-kit/route.ts`, `src/app/api/drive/zips/route.ts`, `src/app/api/share/[token]/files/[fileId]/preview/route.ts`, `src/app/api/share/[token]/files/[fileId]/thumbnail/route.ts`, `tests/share-access.test.ts` (teste existente a atualizar).
- **Risco de regressão.** Alto. Uma falha de sincronização pode provocar recusas temporárias legítimas e é necessário preservar a pré-visualização autorizada.
- **Teste manual.** Preparar ficheiros publicados, em rascunho e sob embargo nas duas contas. Com índice frio, indisponível e desatualizado, validar downloads, miniaturas, vídeo, ZIP e links de partilha pelos fluxos autorizados de teste. Confirmar que apenas os ficheiros permitidos são entregues e que a pré-visualização administrativa tem o âmbito esperado.

### 3.2 — Tornar efetiva a revogação de sessões, permissões e partilhas · P0

- **Objetivo.** Definir e cumprir um prazo de revogação em todos os caminhos de leitura. `getFastSessionUser` verifica o cookie sem testar revogação, `requireFastAdmin` guarda o papel durante 30 segundos, `driveFolderForUser` guarda a associação à pasta durante 60 segundos e `readShare` reutiliza decisões em memória. Imagens privadas têm respostas reutilizáveis pelo navegador durante 24 horas e podem ser servidas desatualizadas durante a revalidação. Exigir autorização atual dentro do prazo acordado, invalidar permissões em todas as instâncias e ajustar a cache HTTP dos conteúdos revogáveis.
- **Ficheiros.** `src/lib/firebase/session.ts`, `src/lib/auth/admin.ts`, `src/lib/drive/resolve.ts`, `src/lib/admin/users.ts`, `src/lib/share/store.ts`, `src/lib/drive/publish.ts`, `src/app/api/drive/files/[fileId]/thumbnail/route.ts`, `src/app/api/drive/files/[fileId]/preview/route.ts`, `src/app/api/share/[token]/files/[fileId]/thumbnail/route.ts`, `src/app/api/share/[token]/files/[fileId]/preview/route.ts`, `tests/proxy.test.ts` (teste existente a atualizar), `tests/share-access.test.ts` (teste existente a atualizar).
- **Risco de regressão.** Alto. Afeta a latência de leitura e a disponibilidade das sessões legítimas.
- **Teste manual.** Com sessão e cache do navegador quentes, desativar uma conta, retirar o papel de admin, trocar a pasta e despublicar uma coleção partilhada. Verificar o prazo efetivo em duas instâncias e por nova navegação com cache ativa. Repetir com uma segunda conta válida para confirmar continuidade de serviço.
- **Referências.** [Firebase — gestão de cookies de sessão](https://firebase.google.com/docs/auth/admin/manage-cookies?hl=en) · [MDN — Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control).

### 3.3 — Tornar os pedidos de serviço recuperáveis

- **Objetivo.** Tanto `PhotoRequest` como `TalkDrawer` repõem `sending` depois do `await`. Se a ação rejeitar, o formulário pode ficar preso. Libertar o estado em `finally`, conservar o texto, mostrar erro acionável e validar o payload recebido antes de chamar métodos de string. Impedir duplicação quando há repetição após resposta incerta.
- **Ficheiros.** `src/components/screens/AssetScreen.tsx`, `src/components/feedback/TalkDrawer.tsx`, `src/lib/admin/actions.ts`.
- **Risco de regressão.** Médio.
- **Teste manual.** Interromper a ligação durante a submissão, restaurá-la e repetir. Confirmar que o botão volta a ficar ativo, o texto é conservado e há um único pedido no dashboard. Validar formulário normal, pedido associado a uma fotografia e sessão expirada.

### 3.4 — Impedir que workers concorrentes corrompam o índice e garantir drenagem na Vercel

- **Objetivo.** A transação da fila protege a aquisição inicial do trabalho. Após expiração do lease, um worker antigo ainda pode concluir ou falhar um trabalho retomado por outro. Além disso, `writeLibraryIndex` apaga todos os blocos fora da sua geração, incluindo potencialmente os de uma escrita concorrente ou de uma leitura em curso. Condicionar escritas finais à identidade da tentativa, proteger a publicação do índice e recolher gerações obsoletas com período de retenção. Acrescentar explicitamente dois mecanismos essenciais:
  - **(a) Segunda passagem na publicação/retirada durante sincronização em curso:** em `setCollectionPublished` (`src/lib/admin/actions.ts:93-101`), `enqueueJob` (`src/lib/jobs/queue.ts:59-70`) ignora o pedido quando `sync-library_${folderId}` já está `running` com lease ativo; marcar uma flag de re-execução pendente no documento do job e re-enfileirar automaticamente em `src/lib/jobs/loop.ts:54-72` quando a sincronização atual terminar, evitando que o índice fique desatualizado.
  - **(b) Mecanismo de drenagem para Vercel (`VERCEL=1`):** como `startJobLoop()` (`src/lib/jobs/loop.ts:12-20`) desativa o `setInterval` na Vercel, criar um endpoint protegido (ex. `src/app/api/cron/jobs/route.ts` autenticado por segredo de cron + configuração em `vercel.json`) para o Vercel Cron drenar retries agendados por `failJob` (`queue.ts:135-144`) e trabalhos `warm-thumbnails` pendentes (`loop.ts:56-58,68-76`).
- **Ficheiros.** `src/instrumentation.ts`, `src/lib/jobs/loop.ts`, `src/lib/jobs/queue.ts`, `src/lib/admin/actions.ts`, `src/lib/drive/library.ts`, `src/lib/library-index/store.ts`, `src/lib/jobs/warm.ts`. Novos ficheiros propostos: `src/app/api/cron/jobs/route.ts`, `vercel.json`, `tests/jobs.test.ts` e `tests/library-index.test.ts`.
- **Risco de regressão.** Alto.
- **Teste manual.** Com dois workers, atrasar uma sincronização além do lease, deixar o segundo publicar e só depois libertar o primeiro. Publicar/despublicar uma coleção a meio de uma sincronização e verificar a segunda passagem automática. Em ambiente `VERCEL=1`, invocar o endpoint de cron autenticado (e recusar sem segredo) e confirmar drenagem de retries e `warm-thumbnails` pendentes.

### 3.5 — Tornar a confirmação de Content Day idempotente por data

- **Objetivo.** A transação atual reserva o pedido individual. Dois pedidos diferentes para o mesmo dia podem passar em paralelo pela verificação de disponibilidade. Uma falha entre criar o evento e gravar o resultado também pode deixar Firestore e Calendar divergentes. Reservar por data civil de Lisboa, usar um identificador estável no Calendar e recuperar confirmações interrompidas.
- **Ficheiros.** `src/lib/admin/content-day.ts`, `src/lib/content-day-requests.ts`, `src/lib/calendar/content-day.ts`, `src/app/api/content-day/requests/route.ts`. Novo teste proposto em `tests/content-day-confirmation.test.ts`.
- **Risco de regressão.** Alto.
- **Teste manual.** Em duas sessões administrativas, confirmar dois pedidos para a mesma data e verificar um único evento e um estado claro para o outro pedido. Simular falha após a criação do evento e repetir a confirmação. Validar também datas distintas e uma data próxima da mudança da hora legal de Lisboa.

### 3.6 — Separar o upload e a publicação do ecrã de administração

- **Objetivo.** `AdminScreen.tsx` reúne painel, promoções, escolha de capas e um fluxo de upload em várias etapas. Extrair o diálogo e a orquestração do upload, mantendo contratos explícitos entre preparação, envio e finalização. Validar dados à entrada e tornar a finalização repetível sem duplicar registos nem publicar um lote incompleto. Fazer a extração e as alterações de comportamento em entregas separadas.
- **Ficheiros.** `src/components/screens/AdminScreen.tsx`, `src/lib/admin/uploads.ts`, `src/lib/admin/content.ts`, `src/lib/admin/upload-ticket.ts`, `src/app/api/admin/uploads/route.ts`, `src/app/api/admin/uploads/complete/route.ts`. Novo componente proposto em `src/components/admin/UploadDialog.tsx`.
- **Risco de regressão.** Alto.
- **Teste manual.** Enviar um lote misto com fotografia, variante e vídeo. Interromper um envio, retomar e repetir a finalização. Confirmar ficheiros, metadados, capas e publicação sem duplicados. Abrir o conteúdo como cliente, verificar também o estado de rascunho e confirmar que promoções e edição de coleções continuam acessíveis.

### 3.7 — Proteção atómica de administradores e integridade na gestão de contas · P0

- **Objetivo.** Impedir que o sistema fique sem administradores e eliminar falhas parciais e falta de validação em `src/lib/admin/users.ts`:
  - **Proteção atómica de administradores:** `keepAnAdmin` (`users.ts:168-173`) lê os documentos `admin` fora de transação antes de `updateAdminUser` (`100-147`) e `deleteAdminUser` (`149-166`), permitindo que dois pedidos concorrentes rebaixem ou eliminem os últimos administradores em simultâneo. Executar a verificação e atualização/remoção do papel dentro de uma transação Firestore (ou bloqueio transacional equivalente) antes de aplicar a alteração no Auth.
  - **Validação em runtime:** em `readUser` (`users.ts:185-207`), validar que todos os campos de `input` são efetivamente strings/objetos esperados antes de chamar `.trim()` e `.length`, protegendo a Server Action contra payloads malformados.
  - **Falhas parciais e `auth/user-not-found`:** em `createAdminUser` (`61-98`) e `clientFolder` (`175-183`), se a criação da pasta no Drive falhar não se deve gravar silenciosamente `driveFolderId: ''`, nem deixar pasta órfã no Drive caso `adminDb().collection('users').doc(uid).set(...)` falhe; em `updateAdminUser` (`121-145`) e `deleteAdminUser` (`157-165`), tratar `auth/user-not-found` de forma explícita (não atualizar/continuar silenciosamente como se o utilizador existisse no Auth sem reconciliação clara) e garantir consistência entre Firebase Auth e Firestore.
- **Ficheiros.** `src/lib/admin/users.ts`, `tests/firestore-rules.test.ts` (teste existente a manter/alargar). Novo teste proposto em `tests/admin-users.test.ts`.
- **Risco de regressão.** Alto. Toca no ciclo de vida de contas e permissões administrativas.
- **Teste manual.** Com apenas dois admins, disparar duas remoções/despromoções concorrentes e confirmar que pelo menos um admin permanece sempre ativo. Testar criação com falha simulada do Drive ou Firestore (confirmar ausência de contas/pastas órfãs), atualização quando o registo falta no Auth e envio de payload inválido à Server Action.

### 3.8 — Corrigir condições de corrida na UI e na sessão do navegador

- **Objetivo.** Eliminar estados presos, troca de sessão entre utilizadores e sobrescrita fora de ordem no cliente:
  - **`LoginScreen.tsx` (`50-116`):** `switchMode` (`50-55`) repõe `pending` para `false` mesmo com `onSubmit` em curso, permitindo submeter outro modo em paralelo e sofrer efeitos tardios da submissão anterior. Impedir `switchMode` enquanto `pending` estiver ativo ou invalidar tentativas obsoletas por identificador de submissão.
  - **`browser-session.ts` (`19-58`):** `establishSession` (`19-26`) partilha a mesma `inFlight` entre chamadas mesmo que o `user.uid` mude, e `endSession` (`43-54`) pode disparar um duplo `DELETE /api/auth/session` (um em `writeSession:37` ao detetar mudança de `generation` e outro em `endSession:53`). Associar `inFlight` ao `uid`/geração e deduplicar a limpeza do cookie de sessão.
  - **`AdminUsers.tsx` (`196-283`):** `onSave` (`196-235`) não envolve as chamadas assíncronas em `try ... finally { setBusy(false) }`, pelo que qualquer exceção deixa o formulário bloqueado (`busy === true`). Aplicar `try/finally` em `onSave` e uniformizar o tratamento em `onRemoveLogo`, `onRemoveBanner` e `onDelete`.
  - **`Favorites.tsx` (`28-54`):** cada `toggle` faz `setIds(result.fileIds)` (`42`) ao resolver; se o utilizador clicar em dois ficheiros distintos em sequência, uma resposta mais lenta pode sobrescrever o estado mais recente. Serializar as mutações ou aplicar atualizações idempotentes por `fileId` com versão/sequência.
- **Ficheiros.** `src/components/screens/LoginScreen.tsx`, `src/lib/firebase/browser-session.ts`, `src/components/admin/AdminUsers.tsx`, `src/state/Favorites.tsx`.
- **Risco de regressão.** Médio.
- **Teste manual.** Em rede lenta simulada: tentar alternar modo durante login/registo; iniciar sessão, terminar rapidamente e entrar com outra conta verificando ausência de duplo `DELETE` e sessão correta; forçar erro de rede ao guardar utilizador no Admin e confirmar desbloqueio do botão; alternar dois favoritos seguidos com latências trocadas e verificar estado final consistente.

### 3.9 — Aplicar backpressure nos ZIPs e escrita em lote nos registos de download

- **Objetivo.** Evitar picos de memória em streaming ZIP e reduzir drasticamente as escritas paralelas no Firestore:
  - **Backpressure e cancelamento em `zipStream.ts` (`54-135`):** no `pull(controller)` (`90-98`), o loop lê todo o ficheiro de entrada e chama `controller.enqueue(value)` sem verificar `controller.desiredSize`, podendo acumular dezenas de MB em memória em clientes lentos numa função serverless. Pausar a leitura conforme `desiredSize` (ou transformar cada entrada por stream com controlo de fluxo) e adicionar flag de cancelamento em `cancel()` (`122-134`) para abortar aberturas/leituras pendentes sem voltar a enfileirar dados.
  - **Escrita em lote em `download-zip` e `downloads.ts`:** `src/app/api/drive/download-zip/route.ts:67-77` dispara até `MAX_ZIP_FILES` (150) chamadas paralelas a `recordDownload` (`src/lib/admin/downloads.ts:15-34`), gerando até 300 escritas distribuídas por 150 commits independentes no Firestore (150 em `download_events` + 150 em `users/{uid}/drive_downloads`). Criar uma função em lote (`recordDownloads`) que agrupe os registos em `WriteBatch` (até 500 operações por commit, ou seja, 1 único commit para 150 ficheiros = 300 escritas). Manter a gravação em `users/{uid}/drive_downloads` até **validar nos logs da Vercel / consumidores externos antes de remover**.
- **Ficheiros.** `src/lib/zipStream.ts`, `src/app/api/drive/download-zip/route.ts`, `src/lib/admin/downloads.ts`. Novo teste unitário proposto em `tests/zip-stream.test.ts`.
- **Risco de regressão.** Médio.
- **Teste manual.** Descarregar um ZIP grande com cliente throttled e cancelar a transferência a meio, verificando libertação imediata do stream do Drive e memória estável. Descarregar um lote de 50–150 ficheiros e confirmar que todos os eventos surgem no dashboard com 1 único batch commit.

## Fase 4 — Melhorias desejáveis de longo prazo

### 4.1 — Consolidar o catálogo, protótipo estático e subcoleção legada após validar logs

- **Objetivo.** Documentar o arranque real do Next.js no README e decidir o destino do protótipo estático (`START_DEMO_WINDOWS.bat`, `START_DEMO_MAC_LINUX.sh`, `index.html`, `app.js`) e da subcoleção `users/{uid}/drive_downloads` apenas após **validar os logs da Vercel e confirmar ausência de consumidores externos antes de remover**. `loadAccountCollections` e `loadClientCollections` de `src/lib/catalog.ts` estão sem referências internas e representam um caminho distinto da biblioteca Drive; confirmar dependências e dados históricos antes de retirar esse código e o índice Firestore associado.
- **Ficheiros.** `README.md`, `src/lib/catalog.ts`, `src/lib/admin/downloads.ts`, `firestore.indexes.json`, `index.html`, `app.js`, `styles.css`, `START_DEMO_WINDOWS.bat`, `START_DEMO_MAC_LINUX.sh`. Rever referências a `assets/`, `public/assets/`, `downloads/` e `public/downloads/` antes de consolidar ficheiros.
- **Risco de regressão.** Médio.
- **Teste manual.** Seguir o README num checkout de teste e validar arranque, login, landing, demo interativo, guias e ZIP de exemplo. Se houver distribuição do protótipo estático, testar também os dois atalhos de arranque na localização decidida e confirmar que a aplicação Next.js mantém os seus recursos públicos.

### 4.2 — Criar cobertura de regressão para os percursos autenticados

- **Objetivo.** Os testes existentes (`e2e/public.spec.ts`, `tests/firestore-rules.test.ts`, `tests/proxy.test.ts`, `tests/share-access.test.ts`, `tests/contrast.test.ts`) cobrem páginas públicas, regras de perfil, proxy, política de partilha e contraste; manter e atualizar estes testes conforme os ajustes das Fases 2 e 3. Automatizar adicionalmente os percursos de duas contas, gestão atómica de admins, publicação e revogação, pesquisa com gralhas, download ZIP com backpressure, falha de upload e recuperação de fila. Usar dados determinísticos e serviços de teste. Registar orçamentos de bytes, tempo e leituras a partir das medições da Fase 2.
- **Ficheiros.** `e2e/public.spec.ts`, `playwright.config.ts`, `tests/firestore-rules.test.ts`, `tests/proxy.test.ts`, `tests/share-access.test.ts`, `vitest.config.mts`, `src/lib/observe.ts`. Novos testes propostos: `e2e/account-library.spec.ts`, `tests/admin-users.test.ts`, `tests/library-search.test.ts`, `tests/zip-stream.test.ts`, `tests/jobs.test.ts`, `tests/library-index.test.ts`, `tests/content-day-confirmation.test.ts`.
- **Risco de regressão.** Baixo.
- **Teste manual.** Repetir a sequência automatizada em staging com duas contas, incluindo rede lenta e falhas simuladas. Confirmar que as medições comparam a mesma massa de dados e permitem associar um aumento de latência à renderização, Firestore, Drive ou fila.
