# Elecciones generales 29N · Sondeos y resultados

Web estática que muestra:

- **Media de sondeos**, con un hemiciclo grande (350 escaños, mayoría 176) y una calculadora de pactos.
- **Resultados en directo** la noche electoral: la página cambia de modo sola cuando hay escrutinio.
- **Tabla de los últimos sondeos**, con enlace a la fuente de cada uno, y la evolución mensual.
- **Hilo de noticias** con titulares y enlaces (Europa Press, El País, elDiario.es, Google News).

Todo funciona con GitHub y es gratis:

- **GitHub Pages** sirve `index.html` y `datos.json`.
- **GitHub Actions** ejecuta `scripts/actualizar.mjs` cada 5 minutos, regenera `datos.json` y hace commit si ha cambiado. Como el programador de GitHub es poco fiable, cada ejecución dura unos 50 minutos y al terminar se relanza a sí misma. El cron de cada 30 minutos queda solo como respaldo. El bucle se detiene solo después de `BUCLE_HASTA`.

## Fuentes

| Dato | Fuente |
|---|---|
| Sondeos y resultado provisional | Tablas de [Wikipedia](https://en.wikipedia.org/wiki/Opinion_polling_for_the_next_Spanish_general_election) (recopilan todas las encuestadoras) |
| Resultados oficiales | Enlace a la web del Ministerio del Interior. Bloquea peticiones automáticas, por eso no se lee directamente. |
| Noticias | RSS de los medios |

La media es ponderada: usa la última encuesta de cada empresa en los 30 días previos, da más peso a las recientes y a las de muestra grande, y excluye las encuestas encargadas por partidos y las hechas durante la veda (LOREG art. 69.7).

## Probar en local

```bash
node scripts/actualizar.mjs
python3 -m http.server 8000
```

Después abre http://localhost:8000

## Publicar

1. Sube el repositorio a GitHub.
2. En **Settings → Pages**, elige *Deploy from a branch*, rama `main` y carpeta `/ (root)`.
3. En **Actions**, ejecuta *Actualizar datos* a mano la primera vez (*Run workflow*).
