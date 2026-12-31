# OpenBot Discord Bridge

Liga bots do Discord aos agentes do [OpenBot](https://openbot.run). Cada agente ganha um bot no seu servidor. A ponte escuta os canais, entrega o pedido ao agente certo pela API local do OpenBot (**Local scripts**) e publica a resposta no Discord com o bot desse agente. Tudo roda no seu computador, em um processo Node.js, com um painel local para configurar.

![Painel local: lista de bots](docs/img/painel-bots.png)

> **English summary.** A local Node.js bridge that gives each OpenBot agent its own Discord bot. Messages are routed by bot name, alias, mention, reply or topic keywords; with no clear target, a default "dispatcher" bot answers or hands the request to a specialist. A local web panel (`http://127.0.0.1:8787`) walks you through first-time setup: add bots, paste and verify each token (stored only on your machine, never in `bots.json`), set topics, a fallback bot, the reply language, the allow-list of Discord users and channel links. Quick start: `npm ci`, then `npm run ui` (or `.\setup.ps1` and `.\config.ps1` on Windows), follow the panel, then `npm start`. Requires Node.js 22.13+ and OpenBot with Local scripts enabled. The UI and docs are in Brazilian Portuguese. MIT licensed.

## O que faz

- **Um bot por agente**, todos no mesmo processo.
- **Quem responde:** o bot chamado pelo nome, apelido, menção ou resposta a uma mensagem dele. Sem alvo, o bot padrão responde ou encaminha ao especialista (`ROUTE: <bot>`); se ele não encaminhar, vale o bot cujos **assuntos** (palavras-chave) aparecem na frase. `!todos` chama todos.
- **Painel local** com roteiro de primeiro uso, bots, token colado e conferido com o Discord, assuntos, bot reserva, idioma das respostas, canais vinculados, lista de autorizados, atividade e tutoriais.
- **No Discord:** anexos nos dois sentidos, mensagem de voz transcrita no próprio PC (opcional), thread por pedido, botões **Tentar de novo**, **Cancelar** e **Salvar nota**, e os comandos `/status`, `/agentes`, `/nota`, `/git`, `/lembrete` e `/lembretes`.
- **Opcional:** sincronizar canais e conversas do OpenBot com o Discord. Vem em modo prévia ou desligado.

## Requisitos

- Windows 10/11 ou Linux, com Node.js **22.13 ou mais novo** (a ponte usa `node:sqlite`).
- OpenBot aberto, com **Local scripts** ligado em cada agente que vai ter bot.
- Um servidor do Discord em que você possa adicionar bots, e um aplicativo no Discord Developer Portal para cada bot, com **Message Content Intent** ligado. O tutorial do painel mostra o passo a passo.
- Opcional, para áudio: Python 3.9+ (veja [Mensagens de voz](#mensagens-de-voz)).

## Começar

No Windows (PowerShell, na pasta do projeto):

```powershell
.\setup.ps1     # instala as dependências e cria o bots.json na pasta de dados
.\config.ps1    # abre o painel em http://127.0.0.1:8787
```

No Linux ou macOS:

```sh
npm ci
npm run ui      # ou ./setup.sh e ./config.sh
```

No painel, a aba **Início** mostra o roteiro de primeiro uso:

1. Coloque o **seu ID do Discord** na lista de autorizados. Com a lista vazia, ninguém é atendido.
2. Crie o bot no Discord Developer Portal.
3. Em **Bots**, cadastre o bot, ligue ao agente do OpenBot e cole o token. O painel confere o token com o Discord antes de salvar.
4. Dê **assuntos** aos bots especialistas (opcional).
5. Vincule um canal do Discord a um canal do OpenBot (opcional).
6. Valide e inicie.

Depois, para ligar os bots:

```powershell
node .\src\cli.js check   # confere tokens, Local scripts e dependências; não conecta os bots
.\start.ps1               # Windows: sobe os bots com um vigia que religa se cair
```

No Linux, use `./start.sh` ou `npm start`. Para iniciar junto com o sistema, veja [docs/implantacao-sem-login.md](docs/implantacao-sem-login.md) (serviço do Windows ou systemd) ou `.\install-autostart.ps1` (Windows, no login).

Rode **uma** ponte por conjunto de tokens. Duas pontes com os mesmos bots respondem tudo em dobro.

## Onde ficam os dados

A configuração e o estado ficam fora do código, na pasta de dados:

| Sistema | Pasta padrão |
|---|---|
| Windows | `%APPDATA%\OpenBot\discord-agentes` |
| Linux/macOS | `$XDG_DATA_HOME/openbot-discord-agentes` (ou `~/.local/share/openbot-discord-agentes`) |

Se existir um `bots.json` na pasta do código, ela vira a pasta de dados. `OPENBOT_DISCORD_DATA` escolhe outra pasta e vale acima das duas regras.

Lá ficam `bots.json`, `bots.previous.json` (cópia anterior a cada gravação), `tokens/`, `logs/`, `inbox/` (anexos recebidos) e os arquivos de estado. O modelo versionado é [`bots.example.json`](bots.example.json).

## Tokens

O jeito simples é colar o token no painel, em **Bots → Editar → Token do bot**. O painel confere o token com o Discord e grava em `<pasta de dados>/tokens/<tokenEnv>.token`, só neste computador. O token não entra no `bots.json` e a API do painel nunca o devolve.

A ponte procura o token nesta ordem:

1. `tokenFile` do bot no `bots.json` (caminho para um arquivo seu);
2. a variável `<tokenEnv>_FILE`, com o caminho de um arquivo;
3. o arquivo salvo pelo painel, `tokens/<tokenEnv>.token`;
4. a variável `<tokenEnv>`, com o próprio token.

Nunca coloque token em commit, issue, print ou chat. Se um token vazar, gere outro no Developer Portal (**Reset Token**) e cole o novo no painel.

## Assuntos e bot reserva

- **Assuntos** (`keywords`) são palavras separadas por vírgula, como `site, layout, css*`. Maiúsculas e acentos não importam. A palavra precisa aparecer inteira; com `*` no fim, vale como começo de palavra (`css*` pega `css3`).
- Quando ninguém foi chamado e o bot padrão não encaminhou, responde o bot com mais assuntos na frase.
- **Bot reserva** (`fallbackHandler`, em Preferências): responde quando nenhum assunto combina. Sem reserva, o bot padrão responde. Cumprimentos curtos ("oi", "bom dia", "hello") ficam sempre com o bot padrão.
- **Idioma das respostas** (`replyLanguage`): vazio, o agente responde no idioma de quem escreveu; `pt-BR` ou `en` fixam o idioma.
- Com um bot só, ele responde direto, sem etapa de encaminhamento.

## Variáveis de ambiente

Todas são opcionais.

| Variável | Para quê |
|---|---|
| `OPENBOT_DISCORD_DATA` | Pasta de dados (`bots.json`, tokens, logs, estado) |
| `OPENBOT_DISCORD_UI_PORT` | Porta do painel. Padrão: `8787`. Os scripts `config.ps1` e `open-panel.ps1` usam a padrão; com outra porta, rode `npm run ui` |
| `OPENBOT_AUTOMATION_DIR` | Pasta com `url` e `token` da API local do OpenBot. Padrão: `%APPDATA%\OpenBot\automation` |
| `OPENBOT_DB` | Banco local do OpenBot, lido só para leitura. Padrão: `%APPDATA%\OpenBot\openbot.db` |
| `OPENBOT_HOME` | Pasta do OpenBot com `Shared/` e `Agents/`, de onde os bots podem devolver arquivos. Padrão: `~/OpenBot` |
| `OPENBOT_VAULT_DIR` | Pasta das transcrições da sincronização de conversas. Padrão: `<pasta de dados>/vault` |
| `OPENBOT_ATTACH_DIR` | Arquivos gerados pelo OpenBot que a sincronização de conversas pode anexar. Padrão: `<OPENBOT_HOME>/Shared/Transfers/generated` |
| `DISCORD_GUILD_ID` | Limita a um servidor do Discord, quando os bots estão em vários |
| `OPENBOT_PYTHON` | Python usado na transcrição. Padrão: `python` no Windows e `python3` nos demais |
| `OPENBOT_WHISPER_MODEL` | Modelo do faster-whisper. Padrão: `small` |
| `OPENBOT_WHISPER_LANG` | Idioma fixo da transcrição (`pt`, `en`…). Vazio: detecta sozinho |
| `GIT_PATH` | Git usado pelo comando `/git`, quando não está no PATH |
| `OPENBOT_DISCORD_DEBUG` | `1` grava detalhes extras no log, sem token e sem texto do pedido |
| `<tokenEnv>` / `<tokenEnv>_FILE` | Token do bot, ou caminho do arquivo com o token |

## Mensagens de voz

A transcrição é opcional e roda no próprio PC, com [faster-whisper](https://github.com/SYSTRAN/faster-whisper). Na pasta do projeto:

```sh
python -m pip install --target runtime/py -r requirements-voice.txt
```

O modelo é baixado para `models/` no primeiro áudio. Sem o pacote, o agente recebe o arquivo de áudio sem a transcrição.

## Segurança e privacidade

- O painel escuta só em `127.0.0.1` e recusa pedidos com Host ou Origin de fora.
- A lista de autorizados vem ligada e vazia: só os IDs do Discord que você colocar podem dar ordens aos bots.
- Os logs passam por redação de segredos. `requests.jsonl` guarda só metadados, sem o texto do pedido.
- Um bot só devolve arquivo (`ARQUIVO: <caminho>`) de pastas permitidas; tokens, cofres e a pasta de automação do OpenBot ficam bloqueados.
- O `.gitignore` deixa de fora `bots.json`, tokens, logs, anexos e estado local.

## Comandos

```sh
node src/cli.js check           # confere tokens, Local scripts e dependências
node src/cli.js start           # sobe os bots e o painel
node src/cli.js ui              # só o painel
node src/cli.js status          # mostra se a ponte está rodando
node src/cli.js chats-preview   # prévia da sincronização de conversas, sem publicar
node src/cli.js buscar "termo" --canal nome --limite 5   # busca no Discord, só leitura
npm test
```

Os testes usam dados fictícios e não conectam no Discord. Para isolar de vez, aponte `OPENBOT_DISCORD_DATA` para uma pasta temporária antes de rodar.

## Documentação

| Documento | Para quê |
|---|---|
| [docs/uso.md](docs/uso.md) | Como chamar os bots, painel, canais, anexos e comandos |
| [docs/manutencao.md](docs/manutencao.md) | Validar, religar, logs, restaurar e problemas comuns |
| [docs/arquitetura.md](docs/arquitetura.md) | Módulos, roteamento, sincronização e API do painel |
| [docs/distribuicao.md](docs/distribuicao.md) | Pacote zip para outro PC |
| [docs/implantacao-sem-login.md](docs/implantacao-sem-login.md) | Serviço do Windows antes do login e alternativa com systemd |

## Limites

- A ponte depende do OpenBot aberto, com Local scripts ligado. Sem isso, ela espera antes de ligar os bots (o painel continua no ar), e pedidos feitos com o OpenBot fechado falham.
- O histórico do canal e o pensamento do agente vêm do banco local do OpenBot, aberto só para leitura. Se o OpenBot mudar o formato desse banco, essas partes podem parar até a ponte ser ajustada.
- Bot novo ou token novo só entram no ar depois de reiniciar a ponte (botão **Reiniciar bridge**, em Início). Vínculos de canal e preferências valem sem reiniciar.

## Licença

[MIT](LICENSE).
