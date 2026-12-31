# Uso

## Como chamar um bot

Todos os bots ficam online e escutam o canal. A resposta sai no próprio Discord.

| Situação | Quem responde |
|---|---|
| Mensagem sem nome, menção ou resposta a um bot | O bot padrão (`defaultHandler`) responde ou encaminha com `ROUTE: <bot>`. Se ele não encaminhar, a ponte escolhe o especialista pelos assuntos (`keywords`). Sem assunto que combine, responde o bot reserva (`fallbackHandler`), se houver; senão, o bot padrão. Cumprimento curto fica com o bot padrão. |
| Nome do bot ou apelido na frase, por exemplo `Suporte, olha esse erro` | Só esse bot. |
| Menção ao bot, ou resposta a uma mensagem dele | Só esse bot. |
| `!todos` no início, `@everyone`, `@here` ou a palavra `everyone` | Todos os bots, cada um uma vez, mesmo se a frase citar um nome. Prefira `!todos`: não avisa o servidor inteiro. Em Preferências, dá para desligar essa chamada geral. |
| Mensagem direta ao bot | Esse bot. |

Com um bot só no canal, ele responde direto, sem a etapa de encaminhamento.

Apelidos ficam em `aliases` e assuntos em `keywords`, no `bots.json` ou no painel (**Bots → Editar**). Assuntos são palavras separadas por vírgula; maiúsculas e acentos não importam; a palavra precisa aparecer inteira, e `*` no fim vale como começo de palavra (`css*` pega `css3`). Ganha o bot com mais assuntos na frase; no empate, o primeiro da lista.

Se o bot padrão devolver `ROUTE: Suporte`, o Suporte é quem fala no Discord. A linha `ROUTE:` não é publicada, nem quando cita um bot que não existe.

Só quem está na lista de autorizados (`accessControl.allowedUserIds`) é atendido. A lista vem ligada e vazia.

## Painel

Abra com `.\config.ps1` (Windows), `./config.sh` ou `npm run ui`. O endereço é `http://127.0.0.1:8787` e o painel só aceita conexão deste computador. Se a ponte já estiver rodando, o painel já está no ar junto com ela, e esses comandos só abrem o navegador.

No painel você pode:

- seguir o roteiro de primeiro uso, na aba Início;
- escolher o bot padrão, o bot reserva, o idioma das respostas, o tempo de espera, o intervalo de consulta, se `!todos` / `@everyone` convocam todos, se o pensamento do agente aparece no Discord e se cada pedido abre uma thread;
- adicionar, editar ou remover bots: nome no Discord, agente do OpenBot, token, assuntos e apelidos (em **Opções avançadas**, a variável e o arquivo do token);
- colar o token do bot: o painel confere com o Discord e grava em `tokens/` na pasta de dados;
- adicionar, editar ou remover vínculos de canal;
- editar a lista de usuários autorizados;
- salvar, recarregar, restaurar a configuração anterior, validar, iniciar e reiniciar a ponte;
- ver métricas, pedidos recentes e o estado da sincronização.

O painel mostra se cada bot tem token. Ele nunca mostra o valor do token.

Ao salvar, o arquivo anterior vai para `bots.previous.json`. Se outra janela gravou no meio tempo, o painel recusa a gravação e pede para recarregar.

Bot novo ou token novo só entram no ar depois de reiniciar a ponte. Use **Reiniciar bridge**, em Início. O reinício é recusado se houver pedido em andamento.

## Canais vinculados

Quando o canal do Discord está em `channelLinks`, o agente recebe o nome do canal OpenBot e o histórico recente desse canal. A resposta continua no Discord. Os bots que atendem um canal vinculado são os agentes membros do canal OpenBot.

A sincronização de canais (`channelSync`) acha os pares que faltam. Com `apply` desligado (padrão), ela só grava a prévia em `channel-sync-preview.json`. Com `apply` ligado, cria o canal privado que falta no Discord e pede ao agente do bot padrão para criar o canal que falta no OpenBot. Para criar canais no Discord, o bot padrão precisa da permissão de gerenciar canais. A sincronização nunca apaga nem arquiva canal. Os vínculos usam o ID dos dois lados e valem sem reiniciar a ponte.

## Conversas do OpenBot no Discord

Opcional e desligada por padrão (`messageSync.enabled: false`). Quando ligada, leva as conversas do OpenBot para o Discord e, se quiser, para uma pasta de notas em Markdown.

| Chat OpenBot | Discord |
|---|---|
| Histórico de um canal vinculado | `#historico-` + nome do canal, privado |
| Mensagem nova de canal vinculado privado | o próprio canal vinculado |
| Mensagem nova de canal vinculado visível para todos | só o `#historico-...` privado |
| Canal arquivado | `#historico-` + nome do canal, privado |
| Chat principal de cada agente | `#chat-` + nome do bot |
| Thread lateral de um agente | thread dentro do `#chat-...` desse agente |

Pedido que já veio do Discord não volta para o Discord. Com `apply` desligado, nada é publicado: a ponte só grava a prévia. `applyChats` limita a um ou mais chats (`*` libera todos). As notas vão para `messageSync.vaultDir`, `OPENBOT_VAULT_DIR` ou `<pasta de dados>/vault`.

## Prévia dos chats

```sh
node src/cli.js chats-preview
```

Monta a prévia sem publicar nada. Nada do histórico entra no Discord enquanto `messageSync.apply` estiver falso.

## Buscar no Discord

O Discord também serve de memória para os agentes. A busca só lê e devolve trechos curtos com link, para não carregar conversas inteiras:

```sh
node src/cli.js buscar "reinicio" --canal chat-suporte --limite 5
```

Sem `--canal`, procura em todos os canais que o bot padrão vê. Só acha o que já foi publicado no Discord.

## Anexos e voz

Arquivos enviados no Discord são gravados em `inbox/<id-da-mensagem>/`, na pasta de dados. O agente recebe o caminho local do arquivo. Se a resposta trouxer `ARQUIVO:` com um caminho permitido (a `inbox/` e as pastas `Shared/` e `Agents/` do OpenBot), o bot devolve o arquivo no Discord. Tokens, cofres e a pasta de automação do OpenBot ficam bloqueados.

Mensagem de voz é salva como anexo e, se o transcritor estiver instalado (veja o README), transcrita neste PC. O agente recebe o texto da fala junto com o caminho do arquivo. Sem transcritor, ou se a transcrição falhar, o agente ainda recebe o arquivo.

## Conversa, thread e comandos

O agente recebe o histórico recente do próprio canal do Discord, além do canal OpenBot vinculado. As respostas ficam no canal principal. Em Preferências, dá para ligar **Abrir uma thread para cada pedido**; nesse caso a confirmação e a resposta também aparecem no canal. Abaixo da resposta há os botões **Tentar de novo**, **Cancelar** e **Salvar nota**.

Comandos no servidor: `/status`, `/agentes`, `/nota`, `/git`, `/lembrete` e `/lembretes`. `/git` mostra o estado do repositório local da ponte. Notas e lembretes ficam neste PC, na pasta de dados.

## O que a pessoa vê no Discord

1. O bot confirma o recebimento.
2. Se houver encaminhamento, a confirmação muda para o nome do especialista.
3. A resposta final substitui ou responde a mensagem original.

Se o agente pedir aprovação, fizer uma pergunta ou precisar do navegador, o Discord recebe o aviso para continuar no OpenBot.
