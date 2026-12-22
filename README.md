# ClassPortal

Mural da sala de aula. O professor cria a sala e compartilha um código de 6 letras. Os alunos entram pelo celular ou computador e publicam textos, fotos e desenhos. O professor acompanha tudo em tempo real, apaga publicações e pode pausar os envios.

**Use agora, sem instalar nada:** https://iagolirapasssos.github.io/ClassPortal/

O ClassPortal funciona de dois jeitos:

| | Sem servidor (GitHub Pages) | Com servidor (Node) |
| --- | --- | --- |
| Instalar | nada | Node, Docker ou hospedagem |
| Onde ficam as salas | no aparelho do professor | no servidor |
| Quando os alunos entram | enquanto o professor está com a página da sala aberta | a qualquer hora |
| Custo | grátis | o da hospedagem |

## Recursos

- Criar sala com nome e nome do professor; código curto, sem letras que confundem (0/O, 1/I/L).
- Link de convite e QR Code (em tela grande para projetar, ou em imagem para imprimir) que já preenchem o código.
- Alunos publicam texto, imagem (PNG, JPG, GIF, WEBP) ou desenho feito na hora.
- Editor de desenho próprio: lápis, borracha, balde de tinta, cores, espessura, desfazer, imagem de fundo. Funciona com dedo e mouse.
- Professor: contador de alunos, pausar/liberar publicações, apagar qualquer publicação, apagar a sala.
- Aluno apaga só as próprias publicações.
- Mural atualiza sozinho a cada poucos segundos.
- Tema claro e escuro automáticos, ícones Google Material Symbols, funciona em WebView (App Inventor/Kodular).
- Imagens reduzidas no aparelho antes do envio, para economizar internet.

## Modo sem servidor (GitHub Pages)

O navegador do professor faz o papel do servidor:

1. O professor cria a sala. Ela fica guardada no próprio aparelho (IndexedDB).
2. Com a página da sala aberta, o aparelho do professor fica disponível para a turma, e a tela não apaga sozinha.
3. Os alunos entram com o código. O aparelho de cada aluno se conecta ao do professor por WebRTC, usando o [PeerJS](https://peerjs.com/). O serviço público e gratuito do PeerJS só apresenta os aparelhos um ao outro; as publicações vão direto de um aparelho para o outro. Quando a rede bloqueia a conexão direta, o PeerJS usa um relé (TURN), e os dados continuam criptografados.
4. O professor confere a chave de cada aluno antes de aceitar uma publicação, com as mesmas regras do servidor.
5. O aluno confere que está falando com o aparelho do professor: cada sala tem um par de chaves ECDSA criado no aparelho do professor (a chave privada nunca sai dele). Ao conectar, o aluno manda um desafio aleatório e só continua se a resposta vier assinada pela chave da sala. A identidade da sala vem no link de convite (`#k=...`); quem entra só com o código guarda a identidade na primeira conexão. As seis primeiras letras aparecem na tela do professor e dos alunos, para conferir de olho.

Segurança:

- Prefira o **QR Code** ou o **link de convite**: os dois já levam a identidade da sala, e nenhum outro aparelho consegue se passar pela sala do professor.
- Textos aparecem sempre como texto, imagens só em PNG, JPG, GIF ou WEBP de até 3 MB, e cada conexão tem limite de pedidos por minuto.
- Nenhuma chave de professor ou aluno é enviada para outros aparelhos.

Cuidados:

- A sala só abre para os alunos enquanto a página dela estiver aberta no aparelho do professor.
- As publicações ficam no aparelho em que o professor criou a sala. Limpar os dados do navegador apaga as salas.
- No botão **Ver como aluno** o professor testa a sala antes da aula, na mesma tela.

Para usar esse modo no seu próprio site estático, publique a pasta gerada por `node scripts/build-demo.js` (modo `p2p`). `MODE=demo node scripts/build-demo.js` gera a demonstração antiga, que guarda tudo em um navegador só.

## O que mudou da versão 1

A versão 1 identificava o professor pelo endereço IP, o que não é seguro: qualquer pessoa na mesma rede (por exemplo, o Wi-Fi da escola) virava "mestre" e podia apagar tudo. A versão 2 corrige isso e outros pontos:

- Acesso por chave secreta: quem cria a sala recebe uma chave de professor; cada aluno recebe a sua ao entrar. As chaves ficam guardadas no navegador e só o resumo (hash) fica no servidor.
- Textos mostrados sempre como texto (antes, um aluno podia injetar código na página de todos).
- Código da sala validado (antes dava para ler arquivos fora da pasta das salas).
- A lista de todas as salas não é mais pública, e o IP dos alunos não é guardado nem exibido.
- Imagens conferidas pelo conteúdo do arquivo, salvas em disco (não mais dentro do JSON) e com nomes aleatórios.
- Gravação segura dos arquivos (uma fila por sala), limite de tamanho, limites de requisições e cabeçalhos de segurança (CSP, nosniff etc.).
- Dados fora da pasta pública, em `data/`.
- Dependências atualizadas e sem pacotes desnecessários; testes automáticos.

## Rodar no seu computador

Requisitos: [Node.js](https://nodejs.org/) 20 ou mais novo.

```bash
git clone https://github.com/iagolirapasssos/ClassPortal.git
cd ClassPortal
npm install
npm start
```

Abra http://localhost:3000. Para os alunos entrarem pela rede da escola, use o IP do computador, por exemplo `http://192.168.0.10:3000`.

## Colocar em produção

### Opção 1: servidor Linux com Node

```bash
npm ci --omit=dev
NODE_ENV=production PORT=3000 DATA_DIR=/var/lib/classportal TRUST_PROXY=1 node server/index.js
```

Use um gerenciador de processos para manter o app ligado, por exemplo `pm2 start server/index.js --name classportal` ou um serviço do systemd. Coloque um proxy reverso com HTTPS na frente (Nginx, Caddy). Exemplo de Nginx:

```nginx
server {
    server_name classportal.seudominio.com.br;
    client_max_body_size 5m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Opção 2: Docker

```bash
docker build -t classportal .
docker run -d --name classportal -p 3000:3000 -v classportal-data:/data -e TRUST_PROXY=1 classportal
```

### Opção 3: Render, Railway, Fly.io e parecidos

Comando de início `npm start`. Defina `TRUST_PROXY=1` e um disco persistente apontado por `DATA_DIR`. Sem disco persistente, as salas somem quando o serviço reinicia.

### Variáveis de ambiente

Todas são opcionais. Veja `.env.example`.

| Variável | Padrão | Para que serve |
| --- | --- | --- |
| `PORT` | `3000` | Porta do servidor |
| `HOST` | `0.0.0.0` | Interface de rede |
| `DATA_DIR` | `./data` | Pasta das salas e imagens |
| `TRUST_PROXY` | vazio | Número de proxies na frente (ex: `1`), para os limites de requisição usarem o IP certo |
| `CORS_ORIGINS` | vazio | Domínios que podem usar a API quando o site fica em outro domínio |
| `MAX_IMAGE_MB` | `3` | Tamanho máximo de cada imagem |
| `MAX_POSTS_PER_ROOM` | `2000` | Publicações por sala |
| `MAX_STUDENTS_PER_ROOM` | `500` | Alunos por sala |

### Backup

Copie a pasta `DATA_DIR`. Cada sala é um arquivo `rooms/CODIGO.json` e as imagens ficam em `uploads/CODIGO/`.

### Limites conhecidos

O armazenamento em arquivos foi feito para um único processo do Node (uma escola, ou algumas turmas ao mesmo tempo). Para rodar vários servidores juntos, troque `server/store.js` por um banco de dados.

## Publicação no GitHub Pages

O workflow `.github/workflows/pages.yml` roda `node scripts/build-demo.js` a cada push na `main` e publica a pasta `_site/` no modo sem servidor.

Para ligar: Settings > Pages > Source: **GitHub Actions**.

Também dá para deixar o site no Pages e a API num servidor: em `public/js/config.js` use `mode: 'server'` e `apiBase: 'https://sua-api'`, e no servidor defina `CORS_ORIGINS=https://iagolirapasssos.github.io`.

## Atualizações

Os arquivos de `public/` são carregados com `?v=VERSÃO` (ex: `css/styles.css?v=2.1.5`) para o navegador não usar cópia antiga. Ao mudar o site, troque essa versão em todos os arquivos de uma vez:

```bash
grep -rl 'v=2.1.5' public | xargs sed -i 's/v=2.1.5/v=2.1.6/g'
```

## Testes

```bash
npm test
```

## Estrutura

```
server/      servidor Express (app.js: rotas, store.js: dados, config.js: variáveis)
public/      site (index.html, room.html, css/, js/)
scripts/     build-demo.js (versão do GitHub Pages)
test/        testes da API
```

## API

| Método | Caminho | Quem |
| --- | --- | --- |
| `POST` | `/api/rooms` | qualquer pessoa (cria sala, devolve a chave do professor) |
| `GET` | `/api/rooms/:code` | qualquer pessoa (nome da sala) |
| `POST` | `/api/rooms/:code/join` | qualquer pessoa com o código (devolve a chave do aluno) |
| `GET` | `/api/rooms/:code/posts?since=rev` | participantes |
| `POST` | `/api/rooms/:code/posts` | participantes (multipart: `text`, `image`) |
| `DELETE` | `/api/rooms/:code/posts/:id` | autor ou professor |
| `PATCH` | `/api/rooms/:code` | professor (`locked`, `name`) |
| `DELETE` | `/api/rooms/:code` | professor |

A chave vai no cabeçalho `Authorization: Bearer <chave>`.

## Componentes de terceiros

- [PeerJS](https://github.com/peers/peerjs) 1.5.5, licença MIT, em `public/vendor/peerjs/`.
- [QR Code Generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4 (Kazuhiko Arase), licença MIT, em `public/vendor/qrcode/`. QR Code é marca registrada da DENSO WAVE.

## Licença

O ClassPortal tem **licença dupla**:

- **[PolyForm Noncommercial 1.0.0](LICENSE)** (grátis): uso pessoal, estudo, pesquisa, hobby e uso por escolas, universidades, ONGs e órgãos públicos, inclusive com modificações.
- **[Licença comercial](COMMERCIAL-LICENSE.md)** (paga): necessária para qualquer uso por empresas ou com fins lucrativos, como vender, hospedar como serviço pago, incluir em outro produto ou usar dentro de uma empresa.

A versão 1 (até agosto de 2024) foi publicada sob CC BY-NC-ND 4.0.

## Autor

Francisco Iago Lira Passos (Prof. Iago Lira) - [YouTube](https://www.youtube.com/@prof.iagolira) - [GitHub](https://github.com/iagolirapasssos)
