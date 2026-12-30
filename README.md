# TiFlux MCP

Conecte **Claude**, **ChatGPT**, **n8n** e outros clientes de IA à sua conta TiFlux e peça em português: abrir e
atualizar tickets, consultar SLA, apontar horas, acompanhar contratos e muito mais.

O TiFlux MCP é um **servidor hospedado**, sempre atualizado e sem instalação: `https://mcp.tiflux.com`

> **O modo local (`npx @tiflux/mcp`) foi descontinuado.** O pacote não recebe mais atualizações nem correções. Use o
> servidor hospedado: o token de API é o mesmo.

## O que você precisa ter

| Requisito | Onde ver ou ativar |
|---|---|
| **Conta TiFlux ativa** com um usuário para cada pessoa que vai usar | [app.tiflux.com](https://app.tiflux.com/) |
| **Licença "API por usuário e MCP"** no usuário | **Configurações → Usuários → Usuários**. A licença é por usuário; para contratar mais, fale com o CSM da sua conta |
| **Licença Tickets ou Chats** no mesmo usuário | Mesma tela. A licença de API só pode ser ativada com pelo menos uma delas |
| **Token de API** desse usuário | Passo a passo abaixo |
| **Permissões do módulo** que você quer usar | As mesmas do portal: o que o usuário não pode ver ou fazer no TiFlux, a IA também não pode |
| **Cliente de IA compatível com MCP** | Alguns planos do Claude, do ChatGPT e de outros clientes não aceitam conectores personalizados |

### Gerar o token

1. Clique na sua foto → **Minha conta** → aba **Sessões**.
2. Em **Sessões API**, gere um novo token.
3. Copie e guarde: ele não aparece de novo. O token vale por 2 anos.

Gerar outro token invalida o anterior. Se **Sessões API** não aparece, falta a licença no usuário.

Tudo o que a IA faz fica registrado em nome do dono do token. Cada pessoa deve usar o próprio. Nunca publique o token em
repositórios, prints ou documentos.

## Como conectar

| Cliente | Como |
|---|---|
| **Claude (web e Desktop)** | Configurações → Conectores → Adicionar conector personalizado → `https://mcp.tiflux.com` → Conectar → autorize com o token |
| **ChatGPT** | Configurações → Conectores → conector personalizado com `https://mcp.tiflux.com` → autorize com o token (depende do plano) |
| **Claude Code** | Comando abaixo |
| **n8n** | Node MCP Client Tool, endpoint `https://mcp.tiflux.com/mcp`, Header Auth `x-tiflux-api-key` |
| **Manus AI** | Conector MCP do tipo HTTP, URL `https://mcp.tiflux.com`, cabeçalho `x-tiflux-api-key` |
| **Outros** | Com cabeçalho: `https://mcp.tiflux.com/mcp` + `x-tiflux-api-key`. Com OAuth 2.0: `https://mcp.tiflux.com` |

```bash
claude mcp add tiflux --transport http https://mcp.tiflux.com/mcp --header "x-tiflux-api-key:SEU_TOKEN" -s user
```

O `-s user` guarda o token só no seu computador. Evite `-s project`: ele grava o token num arquivo do projeto, que pode ir
para o repositório.

## Módulos atendidos

- **Tickets** e **pré-tickets**
- **Apontamentos de horas**
- **Chats**
- **Clientes e solicitantes**
- **Contratos e faturamento**
- **Equipamentos**
- **Base de Conhecimento**
- **Mesas, catálogo de serviços e campos personalizados**
- **Usuários, grupos de atendentes e grupos de permissões**
- **Integrações** e **atividades agendadas** (consulta)

O que a IA pode fazer em cada módulo depende das permissões do dono do token. Ao conectar, o seu cliente de IA recebe a
lista completa e atualizada do que está disponível.

## Como usar

Depois de conectar, peça em linguagem natural:

- _"Quais tickets da mesa Suporte vencem hoje?"_
- _"Aponte 1h30 no ticket 1234, das 9h às 10h30."_
- _"Quantas horas cada técnico apontou em novembro?"_

Dicas:

- Diga a mesa, o cliente e o período: a resposta vem mais rápida e precisa.
- Confira os dados antes de aprovar uma ação que cria, altera ou exclui algo.
- Comece com uma consulta simples, como _"Liste minhas mesas"_, para testar a conexão.

## Se não funcionar

| O que aparece | O que verificar |
|---|---|
| Token inválido ou expirado (401) | O usuário ainda tem a licença **API por usuário e MCP**? Se tem, gere outro token e reconecte |
| Acesso negado (403) | Licença de API no usuário, ou permissão para aquele módulo |
| O conector não conecta | Endereço: conectores web usam `https://mcp.tiflux.com`; clientes com cabeçalho usam `https://mcp.tiflux.com/mcp` |

## Suporte e segurança

Dúvidas, problemas ou relato de falha de segurança: fale com o suporte do TiFlux. Não envie seu token.
