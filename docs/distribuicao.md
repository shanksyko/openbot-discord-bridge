# Distribuir para outro PC

Cada pessoa roda no próprio computador, com o próprio OpenBot, os próprios bots e os próprios tokens. O caminho mais simples é clonar o repositório. Para quem não usa Git, há o pacote zip.

## O que vai no pacote

Rode `.\pack.ps1`. O zip em `dist/` leva código, painel, modelo `bots.example.json`, `transcribe.py`, `requirements-voice.txt`, licença e scripts. Não leva `bots.json`, tokens, logs nem estado local.

## O que a outra pessoa precisa

- Node.js 22.13+
- OpenBot aberto, com Local scripts ligado nos agentes dela
- Um servidor Discord com os bots dela
- O ID do Discord dela na lista de autorizados

## Primeiro uso

```powershell
.\setup.ps1
.\config.ps1
```

Se esta pasta ainda não tiver `bots.json`, a configuração nova fica em `%APPDATA%\OpenBot\discord-agentes`. Instalações que já têm `bots.json` ao lado do código continuam usando essa pasta.

O modelo vem com a lista de autorizados ligada e vazia. Sem o ID, os bots não obedecem ninguém.

O bot padrão é o `defaultHandler` do `bots.json`, não um nome fixo.

## Primeiro uso no painel

O Início mostra o roteiro: ID do Discord, criação do bot, cadastro com o token colado, assuntos, canal e validação. Se a lista de autorizados estiver vazia ou o modelo de exemplo ainda estiver no lugar, o painel avisa.

## O que ainda não está neste piloto

- Instalador `.exe` com Node incluso
- Teste em um PC limpo de outra pessoa
- Checagem automática se o banco interno do OpenBot mudou de formato
