# Arquitetura

Um processo Node.js sobe um cliente Discord por bot. Todos escutam. O roteamento decide quem responde.

```text
Discord  ->  src/bridge.js  ->  Local scripts do OpenBot  ->  agente
                 |                        |
                 v                        v
           resposta no Discord     histórico em openbot.db
```

## Módulos

| Arquivo | Função |
|---|---|
| `src/cli.js` | Comandos `check`, `start`, `ui`, `status`, `chats-preview` e `buscar`. `start` e o serviço sobem o painel no mesmo processo |
| `src/paths.js` | Pasta do código e pasta de dados. Instalação nova usa a pasta do usuário |
| `src/bridge.js` | Login dos bots, anexos, pedido ao agente, publicação |
| `src/routing.js` | Nome, menção, resposta, `@everyone`, `ROUTE:`, assuntos (`keywords`) e bot reserva |
| `src/prompt.js` | Texto enviado ao agente, com o idioma da resposta |
| `src/outbound-files.js` | Arquivos que o bot pode devolver (`ARQUIVO:`), só de pastas permitidas |
| `src/transcribe.js` | Chama `transcribe.py` para transcrever mensagens de voz no próprio PC |
| `src/openbot.js` | API local: enviar, consultar delivery e pendências |
| `src/history.js` | Histórico recente do canal OpenBot, só leitura |
| `src/thoughts.js` | Lê o commentary do turno no banco do OpenBot e monta o status do Discord |
| `src/config.js` | Validação, gravação atômica, revisão e status |
| `src/state.js` | Trava de processo, mensagens já tratadas, log de pedido |
| `src/ui-server.js` | Painel local em `127.0.0.1` |
| `src/channels.js` | Lê `projection_channels` em modo somente leitura |
| `src/sync.js` | Plano de pares, migração por ID e prévia |
| `src/sync-runner.js` | Cria o lado que falta e grava o vínculo |
| `src/chat-catalog.js` | Lista canais, chats principais e threads laterais no banco local |
| `src/chat-messages.js` | Lê mensagens visíveis, anexos, edições e exclusões |
| `src/message-sync.js` | Plano de mapeamento, prévia e deduplicação |
| `src/message-sync-runner.js` | Publica só com `messageSync.apply`; senão grava a prévia |
| `src/vault-sync.js` | Índice e transcrição no vault, com redação de segredo |
| `src/access.js` | Lista de autores autorizados, negando por padrão quando ligada |
| `src/logger.js` | Log estruturado com níveis e redação de segredo |
| `public/` | Interface do painel |

## Roteamento

1. Mensagem de outro bot é ignorada.
2. `!todos`, `@everyone`, `@here` ou `everyone` chama todos, mesmo se a frase também citar um bot. A opção `everyoneResponds` no `bots.json` e no painel liga ou desliga isso. O padrão é ligado. As respostas saem sem nova menção geral.
3. Sem chamada geral, nome, apelido, menção ou resposta a um bot chama esse bot. Se o bot padrão também foi citado junto com outro bot, só o outro responde.
4. Sem alvo, só o bot padrão (`defaultHandler`) recebe o pedido, com instrução para devolver `ROUTE: <bot>` ou responder ele mesmo. Se ele citar um especialista e um apelido curto de outro bot, vale o nome Discord do especialista. Se não houver `ROUTE` e a frase não for cumprimento curto, a ponte escolhe o bot com mais assuntos (`keywords`) na frase; sem assunto que combine, manda ao bot reserva (`fallbackHandler`) ou, sem reserva, publica a resposta do bot padrão. Um `ROUTE:` para um nome que não existe nunca é publicado cru.
5. Com um bot só no canal, não há etapa de encaminhamento: ele responde direto.
6. O especialista publica no Discord com o próprio bot. O bot padrão não responde no lugar dele.

A mesma mensagem não é respondida duas vezes pelo mesmo bot: o par `bot:id` fica em `handled.json`.

## OpenBot

O bridge lê `%APPDATA%\OpenBot\automation\url` e `token` (ou a pasta em `OPENBOT_AUTOMATION_DIR`) para falar com Local scripts. Esse token é do OpenBot, fica onde o OpenBot o grava e nunca é copiado nem exibido. O histórico do canal vinculado sai de `%APPDATA%\OpenBot\openbot.db`, tabela `projection_channel_messages`, em modo leitura. Enquanto o agente trabalha, o Discord pode mostrar o `commentary` do turno, lido de `projection_thread_messages`. A opção `showThoughts` desliga isso.

Não existe rota da API local para publicar no canal OpenBot. Por isso a conversa do Discord não aparece automaticamente dentro do canal OpenBot.

## Sincronização de chats

É o sentido inverso do roteamento, opcional e desligado por padrão: levar as conversas do OpenBot para o Discord e registrar em uma pasta de notas Markdown (o "vault").

- Fonte: `%APPDATA%\OpenBot\openbot.db` (ou `OPENBOT_DB`), só leitura.
- Canais usam `projection_channel_messages`. Chats de agente e threads usam `projection_thread_messages`.
- Entram mensagens visíveis: pedido da pessoa, resposta final, pergunta e anexo. Ficam de fora pensamento, plano e evento interno.
- Threads de trabalho com o mesmo nome de um canal não viram chat novo: o histórico canônico é o do canal.
- Apps do App Studio ficam de fora, salvo `includeAppStudio`.
- Deduplicação pelo ID da mensagem OpenBot. Edição muda o hash e reedita no Discord. Exclusão vem de `sync_message_changes`.
- Com `messageSync.apply` falso, o bridge só grava `message-sync-preview.json` e o índice do vault. Não cria canal e não publica histórico. `vaultApply` grava a transcrição mesmo com o Discord desligado. `skipAttachments` publica só o texto.
- Canal novo de chat de agente nasce privado, no mesmo molde da sincronização de canais.
- Histórico de canal vinculado vai para `#historico-...`. Mensagem nova de canal privado vai ao canal vinculado. Canal visível para todos não recebe conteúdo da sincronização.
- Pedido e resposta que já nasceram no Discord não são republicados. No vault entra só o texto da pessoa.
- Canal Discord `chat-` ou `historico-`, e o ID gravado em `message-sync.json`, não criam canal no OpenBot.
- `message-sync.json` corrompido para a sincronização. O estado é gravado depois de cada canal e de cada pedaço.
- Exclusão no Discord só ocorre com registro explícito em `sync_message_changes`.
- O vault grava um arquivo por chat e mês, com frontmatter completo, e só reescreve quando o conteúdo muda.
- O roteamento atual não muda: mensagem de bot continua ignorada.

## Sincronização de canais

- Vínculo por ID do Discord e do OpenBot. Vínculos antigos, só com nome, ganham os IDs na primeira sincronização.
- OpenBot para Discord: leitura periódica do banco. Canal novo no Discord nasce privado.
- Discord para OpenBot: só o bot padrão trata `channelCreate` e pede ao agente dele para criar o canal. O vínculo só é gravado depois que o ID aparece no banco.
- Estado em `channel-sync.json`. A primeira execução grava `channel-sync-preview.json` e não cria nada enquanto `channelSync.apply` estiver falso.
- Não apaga nem arquiva canal em nenhum lado.
- `bots.json` é relido sem reiniciar. Os bots que atendem um canal vinculado são os membros do canal OpenBot.

API do painel para a sincronização:

- `GET /api/config` inclui `channelLinks` com `discordId`, `channelSync` e `accessControl`.
- `GET /api/sync` devolve `{ state, preview }`.
- `GET /api/activity` devolve `{ events, sync }`. `events` traz os últimos 50 registros de `requests.jsonl` com `event`, `at`, `channel`, `agent`, `status`, `elapsed_sec` e `error`. Sem id de mensagem, delivery ou texto. `sync` é `{ lastAt, pending }` ou `null`.
- `GET /api/options` devolve `{ agents:[{id,name}], openbotChannels:[{id,name}], discordChannels:[{id,name}] }`, sem tokens.
- `GET /api/bridge` devolve `{ running, startedAt, configRevision }`. `startedAt` está em segundos.
- `POST /api/restart` exige Origin do painel. Recusa com 409 se houver pedido em andamento nos últimos 30 minutos. Pedido antigo sem `finished` não bloqueia. Não devolve token.

## Painel

O painel lê e grava `bots.json` pela API local. A resposta pública inclui `tokenPresent` e o caminho de `tokenFile`, nunca o valor do token. A gravação usa arquivo temporário e troca atômica. Corpos acima de 1 MB são recusados (413), e pedidos com Host ou Origin de fora, também.

`POST /api/token` recebe `{ tokenEnv, token }`, confere o formato, pergunta ao Discord quem é o bot (`GET /users/@me`) e grava o token em `<pasta de dados>/tokens/<tokenEnv>.token` (modo 600 no Linux e no macOS; no Windows, vale a permissão da pasta do usuário). Se o Discord recusar (401), nada é gravado. Sem conexão com o Discord, grava e devolve um aviso. A resposta traz só `ok`, `tokenEnv`, `tokenPresent`, `verified`, `botName` e `warning`.

## Processo em produção

No modo serviço, `OpenBotDiscordBridge` supervisiona uma única tarefa que roda o Node na conta do bridge. Esse mesmo processo sobe o painel em `http://127.0.0.1:8787` logo depois da trava, antes de esperar o Local scripts. A sessão 0 não exibe janela. No login, `open-panel.ps1 -Login` espera o painel e abre o navegador, sem subir outro Node. `config.ps1` e `cli.js ui` fazem a mesma abertura na hora: se o serviço existe, pedem o serviço e não iniciam um segundo painel. No modo legado, `watchdog.ps1` mantém `node src/cli.js start` depois do login, e esse start também sobe o painel. Alterações em `src/` entram em vigor após o [reinício coordenado](manutencao.md).

O serviço, o vigia e o painel usam Node. A transcrição de áudio, opcional, usa `transcribe.py` com o pacote local em `runtime/py` (veja `requirements-voice.txt`).
