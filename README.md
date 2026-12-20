# ANI-9 para macOS

O [ANI-9](https://www.ani9.online) numa janela própria no Mac. A interface é a
mesma do site e se atualiza junto com ele; o app acrescenta o que uma aba do
navegador não faz:

- **Avisos com a janela fechada.** Os lembretes da Rotina e os avisos do Foco
  chegam na hora enquanto o app estiver aberto, mesmo sem janela, com
  **Abrir** e **Feita**. Quando o macOS não aceita a notificação do app (ele
  recusa apps sem assinatura da Apple em alguns casos), o aviso aparece num
  painel do próprio app, no canto da tela.
- **Revisões no Dock**: o número de cartões esperando hoje.
- **Menus do macOS** em português: copiar e colar, recarregar, zoom,
  ⌘1–⌘8 para as áreas principais, ⌘, para Configurações.
- **Links para fora** (fontes dos roadmaps, links nos cartões) abrem no
  navegador padrão.
- **Atualização automática**: o app baixa a versão nova sozinho e troca ao
  ser fechado, ou na hora, em "Reiniciar agora".
- **Assistente** (nas contas em que ele está ligado): o assistente e tutor do
  ANI-9 usa o [Claude Code](https://claude.com/claude-code) instalado no seu
  Mac, com o seu login. Ele pode ter mais de uma conversa ao mesmo tempo (a
  do assistente, chamado de qualquer tela, e a do Chat). Sem o Claude Code, o
  resto do app funciona igual.
- **Ilha no notch** (com o Assistente ligado): fora do app, o Assistente
  mora no notch do MacBook (num monitor sem notch, no alto, no meio da tela).
  Com o mouse parado no notch, ela abre com as revisões de hoje, o Foco e o
  próximo lembrete da Rotina; ⌘⇧Espaço ou "Ei, Ani" começam uma conversa por
  voz; os lembretes descem por ela; um PDF ou imagem solto nela vai para o
  Assistente ler.
- **GitHub pelo Assistente** (com o Assistente ligado e a
  [`gh`](https://cli.github.com) instalada e logada no Mac): ele lista e lê
  os pull requests dos repositórios que você permitir, diz o que cada um
  muda, abre um pull request de uma branch que já existe e mergeia. Permitir
  um repositório, abrir e mergear pedem o seu sim num aviso do próprio app,
  um de cada vez. A lista fica no menu ANI-9 → Repositórios do Assistente.
- **Código escrito pelo Assistente.** Peça uma mudança na conversa: uma
  segunda sessão do Claude escreve numa cópia do repositório, numa pasta do
  app, só com ferramentas de arquivo (sem terminal, então nada é testado nem
  executado no seu Mac). O Assistente lê o que mudou e conta a você; com o
  seu sim no aviso, o app envia como uma branch nova, nunca a principal, e
  abre o pull request. O que você não enviar some ao fechar o app.

Os seus dados continuam onde sempre estiveram, na nuvem do ANI-9: o mesmo
login, os mesmos baralhos no site e no celular. O app precisa de internet.

## Instalar

Requer macOS 26 num Mac com Apple Silicon.

1. Baixe `ANI-9-<versão>-macos-arm64.dmg` na
   [página de versões](https://github.com/VitoorFranca/ani9-desktop/releases/latest).
2. Abra o `.dmg` e arraste **ANI-9** para **Aplicativos**.
3. **Primeira abertura.** O app ainda não tem assinatura da Apple, então o
   macOS bloqueia na primeira vez. Abra o ANI-9, feche o aviso, vá em
   **Ajustes do Sistema → Privacidade e Segurança**, role até o fim e clique
   em **Abrir Mesmo Assim** ao lado de "ANI-9". (Desde o macOS 15, o botão
   direito → Abrir não basta.) Pelo Terminal, o mesmo efeito:
   `xattr -dr com.apple.quarantine /Applications/ANI-9.app`.
4. Entre com a sua conta do ANI-9.

Confira o arquivo baixado, se quiser: `shasum -a 256 -c ANI-9-<versão>-macos-arm64.dmg.sha256`.

**Lembretes com o app aberto:** fechar a janela (⌘W) só a esconde; o app
continua no Dock e os lembretes chegam. **⌘Q** encerra o app e, com ele, os
lembretes no Mac (no celular, eles continuam pelo site). Para ele abrir
sozinho, marque **ANI-9 → Abrir ao iniciar sessão**.

## Atualizar

Da versão 0.7.0 em diante o app se atualiza sozinho. Uma vez por dia (e em
**ANI-9 → Procurar atualizações…**) ele procura a versão mais nova, baixa em
segundo plano, confere o arquivo e avisa "Versão X pronta". A troca acontece
quando você sai do app (⌘Q), ou na hora, em **ANI-9 → Reiniciar para
atualizar**. O app nunca se reinicia sozinho. No reinício na hora, se a versão
nova não abrir em um minuto, a anterior volta sozinha. Na troca ao sair não
há essa volta: se o app não abrir depois dela, baixe o `.dmg` de novo.

Quem tem uma versão anterior à 0.7.0 baixa o `.dmg` uma última vez e arrasta
para Aplicativos, substituindo o antigo.

O app só se atualiza sozinho quando está numa pasta sua, como Aplicativos.
Aberto direto da imagem de disco ou da pasta de downloads, ou sem espaço no
disco, ele só avisa que há versão nova e dá o link para baixar.

Como o app não tem assinatura da Apple, o macOS pode pedir de novo o
microfone e as notificações depois de cada atualização.

A maior parte das novidades nem precisa disso: a interface vem do site.

## Desinstalar

Apague `/Applications/ANI-9.app` e, se quiser apagar também a sessão e o
cache, `~/Library/Application Support/ANI-9`. Nenhum dado do ANI-9 fica só no
Mac.

## Desenvolver

```bash
pnpm install
pnpm test            # regras de navegação, ponte, versões, janela, menu
pnpm check           # TypeScript
pnpm start           # abre o app contra https://www.ani9.online
ANI9_DESKTOP_URL=http://127.0.0.1:4320 pnpm start   # contra o app web local
pnpm package         # release/ANI-9-<versão>-macos-arm64.dmg e .zip (assinatura ad-hoc)
```

`ANI9_DESKTOP_URL` aceita https, ou http só neste computador.

### Como funciona

```
src/main/        processo principal: janela, menus, avisos, Dock, versões, motor do Assistente
src/preload/     index.ts expõe window.ani9Desktop à página; aviso.ts, ao painel
src/shared/      o contrato da ponte (canais, tipos e validação com zod)
static/          painel de avisos e tela "sem conexão"
build/macos/     ícone e entitlements
```

A janela abre o site do ANI-9. A página fala com o app só pela ponte
`window.ani9Desktop`:

| Função                                         | O que faz                                               |
| ---------------------------------------------- | ------------------------------------------------------- |
| `bridge`, `version`                            | versão do contrato (1) e do app                         |
| `notify({ tag, title, body?, url?, taskId? })` | aviso; com `taskId`, oferece "Feita"                    |
| `setBadge(n)`                                  | número no Dock (0 apaga)                                |
| `onNavigate(fn)`                               | o menu ou um aviso pede para abrir uma tela (`/rotina`) |
| `onTaskDone(fn)`                               | "Feita" num aviso                                       |

| `assistant.status()` | o Claude Code deste Mac: pronto, ausente ou sem login |
| `assistant.channels` | `true` a partir da 0.3.0: várias conversas ao mesmo tempo, cada uma num canal |
| `assistant.start({ systemPrompt, token, model, channel? })` | abre a conversa do canal (até três; a mais parada cede a vez) |
| `assistant.send(texto, canal?)`, `interrupt(canal?)`, `stop(canal?)` | fala, para a resposta, encerra (sem canal, `stop` encerra todas) |
| `assistant.onEvent(fn)` | texto aos poucos, ferramenta chamada e respondida, fim do turno, uso; cada evento diz o canal |
| `assistant.local` | `true` a partir da 0.6.0: o app pode oferecer ferramentas do próprio Mac (GitHub); o que elas fazem, ou o que você recusa, chega como evento `local`, para a página guardar na conversa |

Um motor sem uso por vinte minutos é encerrado; a página o inicia de novo
quando a conversa continua. Enquanto uma resposta está em andamento, o app
impede que o Mac entre em repouso (uma resposta longa falharia no meio).

O contrato muda só com versão nova de `bridge`, e o site confere cada função
antes de usar. Assim, um site novo continua funcionando com um app antigo.

### Segurança

- Janela com `contextIsolation`, `sandbox` e sem Node; o preload só repassa
  mensagens.
- O processo principal só aceita mensagens da página do ANI-9 (origem e frame
  principal conferidos) e valida cada uma com zod.
- Só o próprio site abre na janela; links `http(s)` e `mailto` vão para o
  navegador; o resto é bloqueado. Nada pode embutir `<webview>`.
- A página não recebe permissões além de copiar para a área de transferência
  e tela cheia.
- O Assistente roda o `claude` que você instalou, sem modificação, com um
  perfil fixo: nenhuma ferramenta do Claude Code (sem terminal, arquivos ou
  web), só as ferramentas do ANI-9 no endereço do próprio site, sem as suas
  configurações, skills, memória ou conectores, e sem guardar a conversa em
  disco. A página só escolhe o texto do tutor, o token da conversa, o modelo e
  o nome do canal (que só escolhe entre os motores do próprio app). Da chamada
  de uma ferramenta, a página fica sabendo o nome e se respondeu, nunca o que
  ela levou ou trouxe. O app nunca vê a credencial do Claude, e encerra a
  conversa se o motor abrir com qualquer ferramenta que não seja do ANI-9 ou
  do próprio app.
- As ferramentas do GitHub são do próprio app: um servidor que escuta só
  neste Mac (`127.0.0.1`), com um token por conversa, e recusa quem vem de
  uma página de navegador. Elas rodam a `gh` que você instalou, sem shell e
  fora de qualquer repositório, só para ler e escrever pull requests dos
  repositórios da sua lista; o app nunca lê a credencial do GitHub. O sim é
  um aviso do sistema preso à janela: a página e o modelo não conseguem
  respondê-lo, Esc cancela e nenhum botão responde ao Return. Sem resposta
  em 4 minutos, ou quando a conversa que o pediu acaba, o aviso some e nada
  é feito. O merge só
  acontece depois de o Assistente ter lido o pull request na conversa, e vai
  preso ao commit que o aviso mostrou.
- O código que o Assistente escreve é escrito por outra sessão do Claude
  Code, aberta numa pasta do app com ferramentas de arquivo e mais nada: sem
  shell, sem git, sem web, sem conectores, sem as suas configurações nem as
  que o repositório traz, e o que está fora da pasta é recusado. O app
  confere o que a sessão diz ter ao abrir e a encerra se houver outra coisa.
  A cópia do repositório vem pela `gh` e é aberta pelo próprio app (só
  arquivos comuns, nunca um atalho, nada fora da pasta). Nenhum comando do
  git roda sobre o que um modelo escreveu: o commit é montado pela API do
  GitHub, só com o que o Assistente leu, numa branch que nunca é a principal
  e nunca à força. Mudanças em `.github/`, `.claude/`, `.husky/`, `.vscode/`,
  `.devcontainer/`, `.mcp.json` e `.gitmodules` não são enviadas.
- A atualização automática só baixa de um lugar: as releases deste
  repositório, por HTTPS, no endereço exato do arquivo
  `ANI-9-<versão>-macos-arm64.zip` da release mais nova. Antes de trocar, o
  app confere o SHA-256 do arquivo com o publicado na mesma release e, no
  pacote aberto, que é o mesmo app (mesmo identificador), que a versão é a
  da release e maior que a atual, e que a assinatura do pacote está íntegra.
  A troca é feita por um script do sistema depois que o app fecha, sem senha
  de administrador. Sem assinatura da Apple, o que garante a origem é o
  próprio repositório: quem publica uma release aqui decide o que roda no
  seu Mac, como já era com o `.dmg` baixado à mão.
- Fuses do Electron: o binário não roda como Node, ignora `NODE_OPTIONS` e
  `--inspect` e só carrega o app de dentro do `app.asar`.

### Versões

1. Mude `version` no `package.json` e faça o commit.
2. `git tag vX.Y.Z && git push origin vX.Y.Z`.

O workflow [`release.yml`](.github/workflows/release.yml) testa, empacota e
publica a release com o `.dmg` (para instalar à mão), o `.zip` (o que um app
instalado baixa para se atualizar) e o SHA-256 de cada um. Antes de publicar,
ele abre o `.zip` como um app instalado faria e abre o app que está dentro: uma
versão que não abre não é publicada. Os apps instalados veem a release nova em
até um dia. Com os segredos de uma conta Apple
Developer (veja o workflow), o app sai assinado e notarizado.

## Licença

[MIT](LICENSE).
