# Portafolio PDF

Sitio para publicar un PDF pesado como portafolio de arquitectura y compartirlo con un enlace y un código QR.

- El PDF se guarda y se entrega tal cual lo subiste. No se recomprime ni se convierte a imágenes.
- Las páginas se dibujan como vector. Al hacer zoom con la rueda sobre el cursor, el visor vuelve a dibujar solo la zona que ves a la resolución de tu pantalla, así que las líneas finas y el texto pequeño se mantienen nítidos hasta 6400 %.
- Con el zoom en 100 % las páginas se voltean en 3D (flechas, arrastre o clic en los bordes). Hay vista de una hoja y vista de libro con dos páginas.
- Una página de administración pide el PDF, lo sube por partes (aguanta archivos de cientos de MB) y devuelve el enlace y el QR en PNG y SVG.
- Corre en Cloudflare Workers con R2. No hay servidor propio que se pueda caer.

## Publicarlo

Necesitas una cuenta de Cloudflare (gratis) con R2 activado y Node 22 o superior. R2 pide una tarjeta al activarlo, pero el plan gratuito incluye 10 GB y no cobra por la salida de datos.

```bash
npm install
npx wrangler login
npx wrangler r2 bucket create portafolio-pdfs
npx wrangler deploy
npx wrangler secret put ADMIN_KEY      # escribe una clave larga; es la que usarás para entrar
```

`deploy` imprime la dirección, por ejemplo `https://portafolio.tu-cuenta.workers.dev`. Ábrela, entra con la clave y suelta el PDF.

## Uso diario

1. Abre la dirección raíz del sitio e ingresa la clave (el navegador la recuerda).
2. Suelta el PDF. El título sale del nombre del archivo y puedes cambiarlo.
3. Al terminar aparecen el enlace `/v/xxxxxxxxxx` y el QR. Descarga el QR en PNG o SVG para ponerlo en el CV o en un correo.
4. Abajo queda la lista de portafolios publicados. Desde ahí copias el enlace, ves el QR, renombras, activas o quitas el botón de descarga y eliminas.

Eliminar un portafolio borra el PDF y deja de funcionar el enlace y el QR. Para actualizar un portafolio, sube la versión nueva y borra la anterior; el enlace nuevo es otro.

## Probarlo en tu computadora

```bash
cp .dev.vars.example .dev.vars        # edita la clave
npm run dev                           # http://localhost:8787
```

Los archivos quedan en una copia local de R2 dentro de `.wrangler/`.

## Qué ve quien recibe el enlace

- Solo el visor. No tiene acceso a la administración ni puede cambiar o borrar nada.
- La dirección tiene 10 caracteres al azar (unos 50 bits), no sale en buscadores y la página lleva `noindex`.
- La vista previa del enlace en WhatsApp o LinkedIn muestra el título y la portada.
- Teclado: ← → o espacio para pasar página, `+` `-` `0` para zoom, `G` índice, `B` hoja o libro, `F` pantalla completa. En pantalla táctil: pellizcar para zoom y deslizar para pasar página.

## Resolución máxima

Al subir un PDF aparece la casilla «Full resolution at all times» (viene marcada). Toda la interfaz está en inglés. Con ella, el visor
prepara cada página de antemano en un lienzo grande (unos 300 ppp en una hoja A3), así el zoom se ve
nítido al instante; encima sigue llegando el redibujado vectorial exacto. Se puede cambiar después
desde la lista («Use standard resolution» / «Use full resolution») sin volver a subir el PDF.

Usa más memoria en la computadora de quien lo abre. El visor ajusta el tamaño solo en móviles y equipos
con poca memoria, y si un equipo no aguanta baja la calidad o la apaga. Para forzar el modo normal en un
equipo concreto, agrega `?hq=0` al enlace.

## Compatibilidad

Se usa la compilación «legacy» de pdf.js (ver `scripts/vendor.mjs`), que incluye lo necesario para
navegadores que no son los más recientes. Si un navegador no logra abrir el visor, muestra un mensaje
con el motivo y un botón para reintentar.

## Límites que conviene saber

- **No editable, pero sí descargable por quien sepa.** El navegador necesita el PDF para mostrarlo, así que alguien con conocimientos puede bajarlo desde las herramientas del navegador. El botón de descarga viene desactivado y el visor no ofrece edición. Si necesitas impedirlo de verdad, hay que dejar de entregar el PDF y servir imágenes, lo que pierde el vector.
- Si las páginas tienen tamaños distintos, el visor usa el de la primera y centra las demás.
- El texto del PDF no es seleccionable en el visor y los enlaces internos del PDF no funcionan.
- El plan gratuito de Workers admite 100 000 solicitudes por día. Una visita normal usa entre 30 y 300 (el visor pide el PDF por trozos), así que alcanza para cientos de visitas diarias.
- Para un PDF muy pesado conviene que esté "optimizado para web" (linealizado). Funciona sin eso, pero abre más rápido con él.
- Un dominio propio (por ejemplo `portafolio.tunombre.com`) se agrega en el panel de Cloudflare, en Workers > portafolio > Settings > Domains. Si lo vas a imprimir en un QR, conviene configurarlo antes de generar el QR, porque el QR guarda la dirección con la que lo creaste.

## Estructura

```
src/worker.js        API: subida por partes a R2, entrega del PDF con Range, lista y borrado
public/index.html    administración (subida, QR, lista)
public/admin.js
public/viewer.html   visor
public/viewer.js     zoom vectorial, volteo, índice
public/vendor/       pdf.js y generador de QR (se copian solos con npm install)
wrangler.jsonc       configuración de Cloudflare
```

## Administración

La página de administración abre en modo oscuro (botón «Light mode» arriba a la derecha; se recuerda la elección).
Tras subir un PDF, o desde el botón «QR» de la lista, el enlace se puede editar y «Refresh QR» redibuja el código
con el enlace nuevo (por ejemplo si cambia el dominio). Con el campo vacío vuelve a la dirección de esta página.
