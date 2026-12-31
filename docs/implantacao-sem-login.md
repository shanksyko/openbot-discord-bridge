# Inicialização antes do login do Windows

## Serviço do Windows

O serviço `OpenBotDiscordBridge` inicia no boot e usa o Agendador de Tarefas para executar uma única instância do Node na sessão 0. Esse processo também sobe o painel local em `http://127.0.0.1:8787`. A sessão 0 do Windows não mostra janela gráfica nem abre o navegador do usuário. Por isso o painel fica só escutando até o login. No login, o atalho `OpenBot-Discord-Panel.lnk` na pasta Inicializar chama `open-panel.ps1 -Login`, espera o painel e abre a página, sem iniciar outro processo Node. A tarefa `OpenBotDiscordBridgeWorker` só é acionada pelo serviço durante a operação normal. Ela usa a conta Windows que já acessa a configuração, os tokens em arquivos locais e o banco SQLite, com privilégios limitados e sem armazenar a senha da conta.

O serviço pode conectar os bots ao Discord antes do login. As respostas dos agentes dependem do endpoint Local scripts do OpenBot Desktop, que normalmente roda na sessão do usuário. Para atender mensagens antes do login, o endpoint também precisa permanecer disponível nesse período.

Com o OpenBot rodando e sem pedidos Discord em andamento, abra o Windows PowerShell como administrador **na mesma conta que normalmente executa o bridge**. Na raiz do projeto, use:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\install-windows-service.ps1 -TestRecovery -EvidencePath .\logs\windows-service-install.log
```

O instalador testa os tokens, a API local, a leitura do SQLite e a conexão HTTPS ao Discord na conta da tarefa antes da migração. Ele guarda o atalho anterior do vigia com o sufixo `.disabled-by-service`, cria o atalho de login do painel, encerra o vigia e valida os bots na sessão 0. `-TestRecovery` interrompe o processo do bridge uma vez e espera que volte com um novo PID e todos os bots conectados. Execute esse teste fora de uma janela com pedidos em andamento. Se o serviço já estiver instalado, rode `.\install-panel-autostart.ps1` para criar só o atalho de login do painel.

```powershell
Get-Service OpenBotDiscordBridge
Get-ScheduledTask -TaskName OpenBotDiscordBridgeWorker
sc.exe qc OpenBotDiscordBridge
sc.exe qfailure OpenBotDiscordBridge
node .\src\cli.js status
```

O resultado esperado é serviço `Running`, tarefa `Running`, `AUTO_START` e recuperação em 5, 15 e 60 segundos, respectivamente. Consulte `logs\bridge.jsonl` para atividade dos bots e os logs **Aplicativo** e **Sistema** do Windows para saídas do processo e recuperação. Após o próximo reboot planejado, confira o horário de início do serviço e dos bots. Com o OpenBot Desktop disponível, valide uma resposta de agente em um canal autorizado.

### Voltar para o vigia

No PowerShell elevado, primeiro desative o serviço e aguarde a tarefa parar. Remova apenas os dois registros desta implantação. Os arquivos de configuração, tokens e dados do bridge continuam no projeto.

```powershell
Set-Service -Name OpenBotDiscordBridge -StartupType Disabled
Stop-Service -Name OpenBotDiscordBridge
Get-ScheduledTask -TaskName OpenBotDiscordBridgeWorker
```

Quando a tarefa estiver `Ready`, execute:

```powershell
Unregister-ScheduledTask -TaskName OpenBotDiscordBridgeWorker -Confirm:$false
sc.exe delete OpenBotDiscordBridge
Remove-Item -LiteralPath "$env:ProgramFiles\OpenBotDiscordBridge\OpenBotDiscordBridge.exe"
Remove-Item -LiteralPath "$env:ProgramFiles\OpenBotDiscordBridge"
$startup = [Environment]::GetFolderPath('Startup')
$shortcut = Join-Path $startup 'OpenBot-Discord-Bots.lnk'
Move-Item -LiteralPath "$shortcut.disabled-by-service" -Destination $shortcut
Remove-Item -LiteralPath (Join-Path $startup 'OpenBot-Discord-Panel.lnk') -ErrorAction SilentlyContinue
```

Em um PowerShell comum, execute `.\start.ps1` na raiz do projeto. Se a instalação original não tinha atalho, pule `Move-Item` e use `.\install-autostart.ps1` para criá-lo.

## Alternativa em Linux

Para manter o servidor OpenBot e o bridge ativos antes de qualquer login, execute o [servidor oficial OpenBot](https://openbot.run/guides/install-openbot-vps) e a integração no mesmo Ubuntu 24.04 LTS, em um host disponível ou em uma VM com inicialização automática. O modelo `deploy/openbot-discord.service` usa a conta Linux `openbot`, aguarda a ordem de partida do servidor, valida a integração e tenta novamente quando o OpenBot ainda não está pronto.

## Preparação

1. Instale o servidor OpenBot e conecte a conta e o provedor pelo fluxo oficial. Confirme os agentes do servidor, habilite **Local scripts** e atualize os IDs em uma cópia da configuração da integração.
2. Prepare Node.js 22.13+ e a integração em `/srv/openbot-discord` com `npm ci --omit=dev`. Deixe o `bots.json` e a pasta `tokens/` nessa pasta, ou aponte `tokenFile` no `bots.json` para arquivos privados com caminho Linux. A conta `openbot` precisa ler a configuração e os tokens e gravar o estado ali, porque a unidade só libera escrita nessa pasta (`ReadWritePaths`).
3. Use `deploy/bridge.env.example` como modelo para `/etc/openbot-discord/bridge.env`. O modelo aponta `OPENBOT_DISCORD_DATA` para `/srv/openbot-discord`; se usar outra pasta de dados, inclua-a em `ReadWritePaths`. Ajuste `OPENBOT_AUTOMATION_DIR` e `OPENBOT_DB` para o servidor, sem armazenar tokens no arquivo de ambiente. Use `0644` para a unidade em `/etc/systemd/system/openbot-discord.service` e confirme que `/usr/bin/node` é o Node da instalação.
4. Valide a unidade com `sudo systemd-analyze verify /etc/systemd/system/openbot-discord.service` e execute `sudo systemctl daemon-reload`. Rode `node src/cli.js check` na pasta da integração, com a conta e as variáveis de ambiente do serviço. A validação consulta o OpenBot local e não abre uma segunda conexão com o Discord.

## Ativação e recuperação

Na janela de troca, deixe as respostas em curso terminarem. No Windows, desative e pare o serviço ou encerre primeiro o vigia e depois o processo Node correspondente, conforme a instalação. Só então execute `sudo systemctl enable --now openbot-discord` no servidor. Mantenha os dados da implantação Windows para recuperação.

Confira `systemctl is-active openbot openbot-discord` e `journalctl -u openbot-discord`. Teste uma mensagem direta para um bot em canal de teste. Depois reinicie o host em uma janela combinada e confirme uma resposta antes de entrar no Windows.

Se precisar voltar, use `sudo systemctl disable --now openbot-discord` antes de restaurar o atalho da integração Windows e executá-la. Essa ordem evita que duas instâncias recebam as mesmas mensagens. Mantenha o painel local e, se administrar o servidor de outro computador, acesse-o por um túnel SSH aprovado.
