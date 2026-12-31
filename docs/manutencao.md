# Manutenção

## Instalar de novo (PC novo ou depois de formatar)

1. Instale Node.js 22.13 ou mais novo.
2. Clone o repositório, ou copie a pasta do projeto, para um caminho estável no perfil do usuário.
3. Se tiver backup da pasta de dados (`bots.json` e `tokens/`), restaure em `%APPDATA%\OpenBot\discord-agentes` (Linux: `~/.local/share/openbot-discord-agentes`). Sem backup, o setup cria um `bots.json` novo e você cola os tokens no painel.
4. Rode:

```powershell
.\restore.ps1
```

5. Abra o OpenBot e ligue **Local scripts** nos agentes.
6. Rode `.\config.ps1` e confira, no painel, os bots, os tokens e a lista de autorizados.
7. Rode `node .\src\cli.js check` e, só então, `.\start.ps1`.
8. Para iniciar no boot, siga o [procedimento do serviço Windows](implantacao-sem-login.md). Para iniciar só no login, use `.\install-autostart.ps1`.

No Linux, use `./restore.sh`, `./config.sh` e `./start.sh`. `restore.ps1` e `restore.sh` não iniciam os bots e não alteram tokens.

## Validar sem mexer nos bots

```powershell
node .\src\cli.js status
node .\src\cli.js check
node .\src\cli.js chats-preview
npm test
```

`status` diz se o processo da ponte está vivo. `check` confere tokens, Local scripts, histórico dos canais, `discord.js` e o transcritor de áudio, sem conectar os bots. Os testes não conectam no Discord.

## Religar com coordenação

Com o serviço do Windows instalado, aguarde os pedidos pendentes e execute `Restart-Service OpenBotDiscordBridge`, ou use **Reiniciar bridge** no painel. Confira `Get-Service OpenBotDiscordBridge`, o status dos bots no painel e `logs\bridge.jsonl`. Para pausar, use `Stop-Service OpenBotDiscordBridge`.

A ponte usa `bridge.lock` para não rodar duas vezes na mesma pasta de dados. O vigia (`watchdog.ps1`) também usa o mutex `Global\OpenBotDiscordBotsWatchdog`.

Reinício coordenado sem o serviço (modo vigia):

1. Avise quem estiver usando o Discord.
2. Encerre o processo do `watchdog.ps1`.
3. Encerre o processo `node` com `src\cli.js start`.
4. Confirme com `node .\src\cli.js status` que parou.
5. Rode `.\start.ps1`.
6. Confira no painel ou em `logs\bridge.jsonl` que cada bot ficou online.

Para parar de vez, remova também o atalho com `.\uninstall-autostart.ps1`. Sem isso, o próximo login sobe o vigia de novo no modo vigia, ou reabre o painel no modo serviço.

## Logs e estado local

Ficam na pasta de dados, salvo `bridge.out.log`, `bridge.err.log` e `logs\panel-open.log`, que o vigia e os scripts gravam na pasta do código.

| Arquivo | Conteúdo |
|---|---|
| `logs/bridge.jsonl` | Log estruturado da ponte: info, aviso, erro e debug |
| `bridge.out.log` / `bridge.err.log` | Saída do processo no modo vigia |
| `requests.jsonl` | Metadados do pedido: canal, agente, delivery, tempo. Sem texto do pedido e sem token |
| `handled.json` | Mensagens já respondidas, para não repetir depois de reinício |
| `bridge-status.json` | Quais bots o processo atual marcou como online |
| `inbox/` | Anexos baixados do Discord |
| `tokens/` | Tokens colados no painel, um arquivo por bot |
| `notes.jsonl` / `reminders.json` | Notas e lembretes criados pelos comandos `/nota` e `/lembrete` |
| `channel-sync.json` | Estado da sincronização de canais: prévia, jobs e último erro |
| `channel-sync-preview.json` | Ações que a sincronização de canais faria |
| `message-sync.json` | IDs já publicados de cada chat, para não repetir. Cada post leva um código fixo (nonce) contra repetição |
| `message-sync-preview.json` | Mapeamento e contagem dos chats, sem o texto das conversas |

Antes de enviar um log para outra pessoa, revise o arquivo. Nunca envie `bots.json`, a pasta `tokens/` nem arquivos de token.

## Configuração

Campos principais de `bots.json` (o painel edita todos):

- `defaultHandler`: nome Discord do bot que responde ou encaminha quando ninguém foi chamado.
- `fallbackHandler`: bot reserva, quando nenhum assunto combina. Vazio: o bot padrão responde.
- `replyLanguage`: idioma das respostas (`pt-BR`, `en`…). Vazio: o idioma de quem escreveu.
- `waitTimeoutSec`: tempo máximo de espera pela resposta do agente.
- `pollIntervalSec`: intervalo de consulta da resposta.
- `channelLinks`: canal do Discord, nome e ID do canal OpenBot. `discordId` é preenchido na primeira sincronização.
- `channelSync`: `enabled`, `apply`, `intervalSec`, `applyNames`. Com `apply` falso, a sincronização só grava a prévia.
- `messageSync`: `enabled`, `apply`, `vault`, `vaultApply`, `intervalSec`, `maxMessagesPerTick`, `applyChats`, `ownerName`, `pauseAfterErrors`, `skipAttachments`, `vaultDir`. Vem desligado. Com `apply` falso, só grava a prévia. `vaultApply` grava a transcrição mesmo com o Discord desligado. `applyChats` vazio não publica nada; `*` libera todos; uma lista limita a esses chats. `skipAttachments` publica só o texto.
- `accessControl`: `enabled` e `allowedUserIds`, a lista de IDs do Discord que podem dar ordens. Vem ligada e vazia.
- `everyoneResponds`: `true` deixa `!todos`, `@everyone` e `@here` chamarem todos os bots. O padrão é ligado.
- `debug`: `false` no dia a dia. `true` grava detalhes extras em `logs/bridge.jsonl`, sem token e sem texto do pedido.
- `bots[]`: `discordName`, `agentName`, `agentId`, `tokenEnv`, `tokenFile`, `aliases`, `keywords`.

O valor do token nunca entra no JSON. Veja a ordem de busca do token no [README](../README.md#tokens).

## Git

Pode versionar: `src/`, `public/`, `test/`, `docs/`, `deploy/`, scripts, `package.json`, `package-lock.json`, `bots.example.json`, `requirements-voice.txt`, `transcribe.py`, `README.md` e `LICENSE`.

Não versionar (o `.gitignore` já cobre): `bots.json`, `bots.previous.json`, `tokens/` e qualquer `*.token`, `.env`, logs, `inbox/`, `vault/`, `runtime/`, `models/`, `node_modules/` e os arquivos de estado (`handled.json`, `bridge-status.json`, `channel-sync*.json`, `message-sync*.json`, `requests.jsonl`, `notes.jsonl`, `reminders.json`).

Antes de publicar, confira com `git status` e `git diff --cached` que nada disso entrou.

## Problemas comuns

| Sintoma | O que conferir |
|---|---|
| `check` diz que falta token | Cole o token no painel (**Bots → Editar**), ou confira se o arquivo em `tokenFile` existe e não está vazio. |
| O painel recusa o token | O Discord não aceitou: gere outro em **Bot → Reset Token** no Developer Portal e cole de novo. |
| `check` diz que falta Local scripts | OpenBot aberto e Local scripts ligado em cada agente. |
| Ninguém é atendido | O seu ID do Discord está na lista de autorizados? Ela vem ligada e vazia. |
| O bot fica online, mas não lê as mensagens | **Message Content Intent** ligado no Developer Portal e permissão para ver o canal. |
| `status` diz parado | Rode `.\start.ps1` depois de um `check` ok. |
| Só o bot padrão responde | A frase não citou outro bot e nenhum assunto combinou. Escreva o nome, mencione, responda a mensagem dele ou dê assuntos aos bots. |
| Respostas em dobro | Há duas pontes com os mesmos tokens. Deixe só uma rodando. |
| Painel não abre | No modo serviço, confira se `OpenBotDiscordBridge` está `Running`: o painel sobe no mesmo processo. Sem serviço, rode `.\config.ps1` ou `npm run ui`. |
| Código novo não mudou o Discord | O processo antigo ainda está no ar. Faça o reinício coordenado. |
