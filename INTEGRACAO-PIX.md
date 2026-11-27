# Pix real no Organiza+ — o que dá, o que não dá e como ativar

> Resumo honesto: **receber Pix** pode ser automático (via Mercado Pago, se você ativar).
> **Enviar Pix de dentro do app NÃO é possível de graça** — o app prepara e registra, e você paga no app do seu banco.
> **Saldo e extrato do banco** entram de graça por **importação de CSV/OFX**; a automação "de verdade" existe (Open Finance), mas depende de serviço externo.

## 1. O que está pronto e funcionando (sem custo, sem conta em provedor)
| Recurso | Como funciona |
|---|---|
| Saldo da carteira | Calculado a partir das movimentações que **você registra ou importa**. Não é o saldo do banco. |
| Extrato | Mostra só o que de fato entrou/saiu (por mês, com filtros). |
| Importar extrato do banco | Você baixa o CSV ou OFX no seu banco e cola no app (Mais → Extrato → ícone de importar). Repetir o período não duplica. |
| Enviar Pix | **Registra** um "conta a pagar" com a chave validada (CPF/CNPJ com dígitos conferidos, telefone +55, e-mail, chave aleatória). Você paga no banco e toca em "Já paguei". |
| Meu dinheiro guardado | Organização **virtual** (objetivos, guardar e retirar). Não aplica nem separa dinheiro no banco. |
| Registro de atividade | Logins, falhas, importações e Pix. Nunca guarda senha, token nem a chave Pix digitada. |

## 2. O que precisa de um provedor (decisão sua)

### 2.1 Receber Pix automaticamente — Mercado Pago (opcional)
- **O que oferece:** cria o Pix (QR Code + copia e cola) e avisa/permite consultar quando foi pago.
- **Onde o dinheiro cai:** na sua **conta Mercado Pago**, não direto no seu banco (depois você transfere).
- **Custo:** abrir conta e credenciais é gratuito; **normalmente há taxa por Pix recebido**. Confira a tarifa atual no site do Mercado Pago **antes** de ativar. Eu não contrato nada por você.
- **O que pedem:** conta Mercado Pago verificada (CPF e dados pessoais) e uma aplicação criada no painel de desenvolvedores para obter o *Access Token*.
- **Importante:** o código desse adaptador foi escrito seguindo a documentação pública (`POST /v1/payments` e `GET /v1/payments/{id}`) e testado **somente contra um servidor simulado**. Faça o primeiro teste com **R$ 1,00** reais e confira o resultado no app do Mercado Pago.

**Passo a passo para ativar**
1. Crie a conta no Mercado Pago e uma aplicação em *Seus negócios → Configurações → Credenciais* (painel de desenvolvedores). Copie o **Access Token de produção**. (Há também credenciais de teste para treinar sem dinheiro.)
2. No Render → seu serviço do backend → *Environment*, adicione:
   - `MP_ACCESS_TOKEN` = o token (nunca coloque no app/frontend nem no GitHub)
   - `MP_WEBHOOK_TOKEN` = uma senha longa inventada por você (ex.: 30 letras e números)
3. No painel do Mercado Pago, configure o aviso de pagamentos (webhook/notificações) para o evento de **pagamentos** apontando para:
   `https://backend-app-organiza.onrender.com/api/pix/webhook/mercadopago?segredo=SUA_SENHA`
   (mesma senha de `MP_WEBHOOK_TOKEN`).
4. Faça *Deploy* do backend. No app: Carteira → Receber Pix → o aviso "ainda não está ativado" some e aparece o formulário.
5. Teste com R$ 1,00.

**Como a segurança funciona**
- O aviso (webhook) **não é confiado**: o servidor só usa o número do pagamento e **pergunta ao Mercado Pago** o status real.
- Só vira "recebido" quando o provedor diz *approved* **e** o valor é igual ao da cobrança. Valor diferente = recusado e registrado.
- Uma cobrança só pode ser lançada **uma vez** (mesmo com várias consultas ao mesmo tempo). Estorno gera uma saída correspondente.
- Pedido repetido (cabeçalho `Idempotency-Key`) devolve a mesma cobrança, sem cobrar duas vezes.

### 2.2 Enviar Pix de dentro do app — por que não está ligado
Iniciar um Pix em nome do usuário exige ser (ou usar) uma **instituição autorizada pelo Banco Central** (iniciadora de pagamento / API Pix de banco) e **cadastro e aprovação** da instituição, normalmente com **custo** (mensalidade e/ou tarifa por transação). Não existe API gratuita aberta para uma pessoa física disparar Pix da própria conta. Por isso o app **não finge** enviar: ele registra e você paga no banco.

Caminhos reais, se um dia quiser:
1. **Banco com API Pix para empresa (PJ)** — alguns bancos oferecem a quem tem CNPJ/conta empresarial (ex.: Efí, Inter PJ, e outros). Exige conta PJ, certificado/credenciais e aprovação do banco. Verifique tarifas e requisitos no banco.
2. **Iniciador de Pagamento (Open Finance)** de um provedor autorizado — normalmente contrato comercial e cobrança por uso.
3. Manter como está (registrar e pagar no banco). É grátis e seguro.

### 2.3 Saldo e extrato automáticos do banco
- **Meu Pluggy (Open Finance, somente leitura):** conecta suas contas, atualiza a cada ~24h, tem plano gratuito limitado (confira condições atuais). Ele **não envia Pix**. Não implementei o adaptador porque não consegui validar a documentação da API dele; se quiser, é o próximo passo natural.
- **Importar CSV/OFX** (já pronto): grátis, funciona com qualquer banco que exporte extrato.
- Sandbox: os provedores acima têm ambientes de teste; use-os antes de ligar dinheiro real.

## 3. Segurança (o que o código garante)
- Chaves secretas **só no servidor** (variáveis de ambiente do Render). O app nunca vê.
- Nenhuma senha bancária é pedida ou guardada.
- O app **não altera saldo**: só a API calcula, a partir das movimentações.
- Validação no servidor (valores, chaves Pix, tamanho de importação), limite de pedidos por IP, proteção contra duplicidade (importação, cobrança, estorno, envio repetido em 2 min).
- Cada usuário só enxerga os próprios dados (filtro por `userId` em todas as consultas).
- Auditoria com expiração automática em 180 dias.

## 4. Antes de usar dinheiro de verdade
- Teste com valores pequenos e confira no app do banco/Mercado Pago.
- Nunca publique o `.env` nem o token no GitHub.
- Se um provedor cobrar algo, **me avise para decidirmos juntos** — nada é contratado automaticamente.
