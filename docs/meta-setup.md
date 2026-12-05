# App da Meta, passo a passo

O que fazer no painel de desenvolvedores da Meta para o insta-watcher receber comentários e mensagens da sua conta e responder. Leva de 30 minutos a uma hora na primeira vez. Não precisa de CNPJ, App Review nem verificação de empresa: o app atende só a sua própria conta profissional, e para isso o acesso padrão (Standard Access) basta.

A Meta muda nomes de menu com frequência. Se um item não estiver onde este guia diz, procure pelo nome em inglês, entre parênteses.

## Antes de começar

- [ ] **Conta profissional no Instagram** (Criador ou Comercial). Conta pessoal não usa a API. No app: Configurações e atividade › Tipo de conta e ferramentas › Mudar para conta profissional. É gratuito e reversível. Não precisa ligar a uma Página do Facebook.
- [ ] **Uma conta no Facebook**, só para entrar no painel de desenvolvedores.
- [ ] **O insta-watcher no ar, com endereço público HTTPS.** A Meta testa a URL do webhook na hora de salvar, e exige as páginas de privacidade para publicar o app. Rode `./scripts/setup.sh` (`docs/deploy.md`) até ele mostrar o resumo. Pode deixar os segredos da Meta em branco na primeira rodada: você preenche no passo 3 e roda o script de novo.
- [ ] **Uma segunda conta do Instagram** (qualquer uma, pessoal serve) para testar no fim. Comentário da própria conta é ignorado de propósito.

Os valores que você vai colar na Meta aparecem com:

```sh
./scripts/setup.sh --show
```

## 1. Conta de desenvolvedor

1. Entre em [developers.facebook.com](https://developers.facebook.com) com a conta do Facebook.
2. **Começar** (Get Started): aceite os termos, confirme o email ou telefone e escolha "Desenvolvedor" como função, se perguntar.

## 2. Criar o app

1. **Meus apps › Criar app** (My Apps › Create App).
2. Nome do app: qualquer um (ex.: "insta-watcher da minha conta"). Email de contato: o seu.
3. **Caso de uso** (Use case): escolha **Gerenciar mensagens e conteúdo no Instagram** (Manage messaging & content on Instagram). É a "API do Instagram com login do Instagram".
   - Não escolha a Marketing API nem "Login do Facebook": eles pedem review pesado ou quebram o fluxo depois com "cliente incompatível".
4. **Portfólio empresarial** (Business portfolio): "Ainda não quero conectar" serve.
5. Confirme e crie. O app nasce em **Desenvolvimento** (Development). Fica assim até o passo 8.

## 3. Os dois segredos e o ID do app

O insta-watcher confere a assinatura de cada webhook com o segredo do app. A Meta mostra dois segredos diferentes e a documentação não deixa claro qual assina, então o sistema aceita qualquer um dos dois e precisa de ambos.

1. **Configurações do app › Básico** (App settings › Basic) › **Chave secreta do app** (App secret) › Mostrar. Esse é o `META_APP_SECRET`.
2. **Casos de uso** (Use cases) › Instagram › **Personalizar** (Customize) › **Configuração da API com login do Instagram** (API setup with Instagram login). Na seção do app do Instagram, **Chave secreta do app do Instagram** (Instagram app secret). Esse é o `INSTAGRAM_APP_SECRET`.
3. Na mesma seção, o **ID do app do Instagram** (Instagram app ID), só números. Esse é o `INSTAGRAM_APP_ID`. Não é segredo, mas é ele que liga o botão "Conectar com o Instagram" do painel (passo 5).
4. No seu terminal (não cole os segredos em chat, email ou issue):

   ```sh
   ./scripts/setup.sh
   ```

   Ele pede os dois segredos sem mostrar na tela, pede o ID, guarda no `.env` e sobe a API.

## 4. Permissões

Na mesma página de configuração da API com login do Instagram, confira que o caso de uso tem estas permissões (Permissions). Adicione as cinco: o botão "Conectar com o Instagram" pede todas, e a Meta recusa o login se faltar uma no app.

| Permissão | Para quê |
|---|---|
| `instagram_business_basic` | Ler o perfil e os posts |
| `instagram_business_manage_comments` | Receber comentários e responder em público |
| `instagram_business_manage_messages` | Mandar DMs, receber mensagens, botões e o Chat |
| `instagram_business_manage_insights` | Página de insights: alcance, visualizações, público, seguidores online |
| `instagram_business_content_publish` | Agenda: publicar os posts agendados |

Se faltar alguma, adicione em **Permissões e recursos** (Permissions and features) do caso de uso. Em Standard Access elas valem para contas com função no app, que é o caso da sua.

## 5. Ligar a sua conta

### Pelo botão do painel (recomendado)

1. Na configuração da API com login do Instagram, seção **Configurar o login comercial do Instagram** (Set up Instagram business login) › **Configurações do login comercial** (Business login settings) › **URIs de redirecionamento do OAuth** (OAuth redirect URIs). Cole a URL de retorno: `https://SEU_ENDERECO/api/instagram/callback` (o `--show` imprime pronta, e o painel mostra em Configurações com um botão de copiar). Salve. Ela precisa ser **idêntica**, sem barra no fim.
2. Enquanto o app está em Desenvolvimento, a conta precisa ter função no app: **Funções do app › Funções › Testadores do Instagram** (App roles › Instagram Testers) › adicione o @ e aceite o convite no app do Instagram (Configurações e atividade › Apps e sites › Convites de testador). Sem isso, o login responde "Insufficient Developer Role".
3. No painel do insta-watcher, **Configurações › Conectar com o Instagram**. Entre com a conta **profissional** e autorize as permissões. O Instagram devolve você ao painel com a conta conectada: o token de 60 dias fica guardado criptografado, renova sozinho, e a conta já sai inscrita nos webhooks (o passo 7 fica feito).
4. Se a volta der erro, a mensagem no painel diz o motivo. O mais comum é a URL de retorno diferente da cadastrada (http em vez de https, outro endereço, barra no fim) ou o túnel rápido que mudou de endereço.

Para trocar o token depois (permissão nova, token recusado), é só clicar em **Conectar de novo** com a mesma conta.

### Colando o token (alternativa)

Para quem não preencheu o `INSTAGRAM_APP_ID`, ou prefere não usar o botão:

1. Ainda na configuração da API com login do Instagram, seção **Gerar tokens de acesso** (Generate access tokens) › **Adicionar conta** (Add account).
2. Entre com a conta profissional do Instagram e autorize as permissões do passo 4.
3. Se a Meta pedir a conta como testadora: **Funções do app › Funções › Testadores do Instagram** (App roles › Instagram Testers) › adicione o @. Depois aceite no app do Instagram: Configurações e atividade › Apps e sites (Website permissions) › **Convites de testador** (Tester invites). Sem o aceite, o erro é "Insufficient Developer Role".
4. Ao lado da conta, **Gerar token** (Generate token). Copie o token inteiro. Ele começa com `IG` e tem centenas de caracteres. Um token que começa com `EAA` é do Facebook e não serve.
5. Guarde no insta-watcher, sem colar em lugar nenhum além do prompt:

   ```sh
   ./scripts/iw set-token
   ```

   Ou cole no painel, em **Configurações**. O sistema valida o token na Meta, mostra o @ da conta e guarda criptografado. Ele renova sozinho antes dos 60 dias de validade. Se um dia vencer (o painel avisa), repita este passo.

## 6. Webhook

Na configuração da API com login do Instagram, seção **Configurar webhooks** (Configure webhooks):

1. **URL de callback** (Callback URL): `https://SEU_ENDERECO/webhook` (o `--show` imprime pronto).
2. **Token de verificação** (Verify token): o valor de `WEBHOOK_VERIFY_TOKEN` (também no `--show`).
3. **Verificar e salvar** (Verify and save). A Meta chama a URL na hora: o insta-watcher precisa estar no ar. Se o botão ficar cinza, cole o token de novo: editar a URL costuma limpar o campo.
4. Na lista de campos (Webhook fields), **assine** (Subscribe):
   - `comments`: comentários nos posts e reels;
   - `messages`: mensagens diretas, respostas a stories, toques em respostas rápidas e o eco das mensagens enviadas;
   - `messaging_postbacks`: toques em botões (o "Já segui" do follow gate).

## 7. Inscrever a conta no app

O webhook verificado ainda não basta: a conta precisa ser inscrita no app. Sem isso, a Meta não manda nada. Quem conectou pelo botão (passo 5) já está inscrito: só refaça se mudar os campos do passo 6.

```sh
./scripts/iw subscribe
```

Ou, no painel, **Configurações › Inscrever webhooks**. Refaça sempre que mudar os campos do passo 6.

## 8. Páginas legais e publicação

A Meta só entrega eventos de quem não tem função no app (ou seja, de qualquer seguidor) com o app **publicado** (Live). Em Desenvolvimento, nada chega dos outros.

1. **Configurações do app › Básico**:
   - **URL da Política de Privacidade**: `https://SEU_ENDERECO/privacy`
   - **URL dos Termos de Serviço**: `https://SEU_ENDERECO/terms`
   - **Exclusão de dados do usuário** › "URL de instruções de exclusão de dados": `https://SEU_ENDERECO/data-deletion`
   - **Categoria** e **ícone do app**, se pedir.
   - Salve. As três páginas são servidas pelo insta-watcher e mostram o `LEGAL_CONTACT_EMAIL`. Abra cada uma no navegador antes de salvar: sem o email configurado, elas dão 404.
2. **Publicar** (Publish), no topo do painel do app, ou **Modo do app: Ativo** (App mode: Live). Para a sua própria conta, em Standard Access, isso não pede App Review nem verificação de empresa.

## 9. Testar

```sh
./scripts/iw doctor
```

Corrija toda linha marcada `XX`. Depois, de ponta a ponta:

1. No painel, crie uma campanha (Campanhas › Nova) com a palavra `teste` num post seu.
2. Da **segunda conta**, comente `teste` nesse post.
3. Em segundos: o painel mostra a entrega em **Entregas**, o webhook em **Diagnóstico**, e a DM chega na segunda conta. Ela pode cair em **Solicitações de mensagem** se a segunda conta não segue a sua.

Para o Chat: da segunda conta, mande uma mensagem no direct. Ela aparece em **Chat › Conversas**.

## Nada chega? Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Login pelo botão volta com "A Meta recusou o login" | URL de retorno não cadastrada ou diferente (passo 5), ou a permissão `instagram_business_manage_insights` não está no caso de uso (passo 4): o botão pede as cinco |
| "Insufficient Developer Role" | A conta não está como testadora, ou o convite não foi aceito no app do Instagram (passo 5.3) |
| Verificação do webhook falha | Token de verificação diferente do `.env`, instalação fora do ar, ou endereço sem HTTPS válido. Abra `https://SEU_ENDERECO/health` no navegador |
| 401 em todo webhook (Diagnóstico ou `docker compose logs api`) | Segredo do app errado no `.env`. Confira os dois do passo 3 e rode `./scripts/setup.sh` de novo |
| Nada chega ao comentar | App em Desenvolvimento (passo 8), campo `comments` não assinado (passo 6), conta não inscrita (passo 7), ou o comentário é da própria conta |
| Mensagens no direct não chegam | Campo `messages` não assinado, ou a conta não foi reinscrita depois de incluí-lo (passo 7) |
| `Failed to decrypt` (código 190) no `set-token` | O texto colado não é um token válido: colagem incompleta, caractere invisível do terminal, ou token do Facebook (`EAA...`) no lugar do token do Instagram (`IG...`) |
| Erro de permissão ao enviar DM | Token sem `instagram_business_manage_messages` (passo 4). Gere um novo depois de adicionar a permissão |
| Insights vazios | Token sem `instagram_business_manage_insights`. Adicione a permissão, gere um token novo e guarde com `set-token` |
| Parou de chegar depois de mudar o endereço | A URL de callback antiga ficou no app. Atualize no passo 6. Com o túnel rápido isso acontece a cada reinício do túnel |
| Webhook chega mas a DM não sai | `./scripts/iw doctor` e a página Diagnóstico. Envio pausado, token recusado e fila parada aparecem lá |

## Regras da Meta que valem sempre

- **Private reply** (a DM em resposta a um comentário): uma por comentário, em até 7 dias depois do comentário.
- **Mensagem direta** fora disso: só depois que a pessoa escreveu, dentro de 24 horas da última mensagem dela. Por isso não existem sequências nem broadcast.
- Até **750 private replies por hora** por conta. O excedente espera na fila.
- Botões: até 3 por mensagem, título com até 20 caracteres. Respostas rápidas: até 13, título com até 20 caracteres.
- Apps de mensagem precisam de uma saída para um humano. No insta-watcher, o modo humano e a opção "Chamar você" dos fluxos cumprem isso.
- Atender a conta de outra pessoa ou empresa com o seu app exige Advanced Access (App Review e verificação de empresa). Cada pessoa deve instalar o seu.

## O que já foi verificado

Com o app em Live, em Standard Access e com a conta inscrita: comentário de uma conta sem função no app chega por webhook, a private reply é entregue, a resposta a story chega em `messages`, o toque em botão chega em `messaging_postbacks`, e `is_user_follow_business` devolve `true` e `false`. Em Desenvolvimento, nada chega. Publicar exigiu só as URLs de privacidade, termos e exclusão de dados.

A resposta do `/me` traz dois IDs: `user_id` é o da conta profissional (igual ao `entry.id` dos webhooks) e é o que o sistema guarda; `id` tem escopo do app e não é usado.
