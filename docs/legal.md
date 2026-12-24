# Registro de jornada: comprobación para la gestoría

Qué pide la ley, cómo lo cumple la aplicación y qué falta por confirmar. Preparado el 23 de diciembre de 2026 y actualizado el 25 con el total del mes.

**La gestoría todavía no lo ha revisado.** La parte 1 usa respuestas de ejemplo, marcadas como DEMO al final. Este documento no es asesoramiento legal.

## Lo que pide la ley y cómo se cumple

Fuente: [Estatuto de los Trabajadores, texto consolidado del BOE](https://www.boe.es/buscar/act.php?id=BOE-A-2015-11430), leído el 23 de diciembre de 2026.

| Requisito                                                                                                               | Artículo | En la aplicación                                                                                                                  | Estado                                  |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Registro diario con la hora de inicio y de fin de cada persona                                                          | 34.9     | Cada persona ficha la entrada y la salida con su PIN                                                                              | Cubierto                                |
| Conservar los registros cuatro años                                                                                     | 34.9     | Las filas no se borran antes de cuatro años. Ver [retention.md](retention.md)                                                     | Cubierto                                |
| Registros a disposición de la persona, sus representantes y la Inspección                                               | 34.9     | Cada persona ve y descarga los suyos. El encargado descarga los de todos en CSV o PDF. Los representantes no tienen acceso propio | Por confirmar                           |
| Cómo se organiza el registro: convenio, acuerdo de empresa o decisión de la empresa tras consultar a los representantes | 34.9     | Es una decisión del bar, fuera de la aplicación                                                                                   | Pendiente del bar                       |
| Tiempo parcial: total de cada mes y copia para la persona junto con la nómina                                           | 12.4.c   | La exportación da una línea por persona con el total del mes. La copia con la nómina hay que entregarla a mano                    | Total cubierto, copia pendiente del bar |
| Horas extraordinarias: total del periodo de pago y copia del resumen con la nómina                                      | 35.5     | La aplicación no separa horas ordinarias, complementarias y extraordinarias                                                       | **No cubierto**                         |

Las correcciones no borran nada: la fila original se conserva marcada como sustituida, con quién la cambió, cuándo y por qué.

## Qué sale en la exportación

Muestra con personas inventadas. Los fichajes salieron de la aplicación en Docker y la línea del total se añadió después con el mismo código de la exportación: [CSV](registro-jornada-muestra.csv) y [PDF](registro-jornada-muestra.pdf).

En el panel: "Turnos y jornada", botón de exportar, mes y formato. El archivo se llama `registro-jornada-AAAA-MM.csv` o `.pdf`. Las horas son las de España peninsular.

| Campo         | Contenido                                                           |
| ------------- | ------------------------------------------------------------------- |
| Empleado      | Nombre de la persona                                                |
| Fecha         | Día de la entrada                                                   |
| Entrada       | Fecha y hora de entrada                                             |
| Salida        | Fecha y hora de salida. Vacío si sigue abierta                      |
| Horas         | Horas entre entrada y salida, con coma decimal                      |
| Método        | Cómo se fichó: `pin`, la persona con su PIN; `owner`, el encargado  |
| Estado        | `original`, `corregido` o `sustituido`. Las sustituidas no se suman |
| Corregido por | Quién hizo la corrección                                            |
| Motivo        | Por qué se corrigió                                                 |
| Corrige a     | Identificador de la fila que sustituye                              |

Después de los fichajes hay una línea por persona: `Total AAAA-MM` en la fecha, las horas del mes y el estado `total`. Cada fichaje corregido cuenta una vez, con su última versión. Los que no tienen salida no cuentan, y la línea dice cuántos son.

Un turno que pasa de medianoche es una sola fila, con la fecha de la entrada. Una pausa se registra fichando la salida y una entrada nueva.

## Preguntas para la gestoría

1. ¿Vale el formato de la exportación para una inspección, sin DNI de la persona ni CIF de la empresa?
2. La exportación trae una línea con el total de horas del mes por persona. ¿Basta con ese total?
3. ¿Hay personas a tiempo parcial u horas extraordinarias? Si las hay, ¿cómo quiere recibir la separación de horas?
4. ¿Vale que una pausa se registre como salida y entrada?
5. ¿Pide algo más el convenio de hostelería de la provincia?
6. ¿Quién guarda la prueba de que cada persona recibió su resumen mensual?

## Reforma pendiente: registro digital

El Gobierno prepara un real decreto para que el registro sea digital y la Inspección pueda consultarlo a distancia. A 23 de diciembre de 2026 no hemos encontrado que esté aprobado ni publicado.

- Una [web especializada](https://www.elregistrodejornada.com/la-ley/estado-de-la-norma) y [otra](https://registrorario.es/blog/fichaje-digital-obligatorio-real-decreto.html) siguen su tramitación. Según lo publicado, el Consejo de Estado emitió un dictamen desfavorable en marzo de 2026.
- No lo hemos podido confirmar en el BOE ni en las referencias del Consejo de Ministros.
- **Volver a comprobarlo el 1 de febrero de 2027**, y antes si el BOE publica la norma.

## Respuesta de la gestoría

**DEMO, pendiente de confirmar.** Nadie de la gestoría ha respondido. La parte 1 funciona con estas respuestas de ejemplo:

| Pregunta | Respuesta de ejemplo                                                 |
| -------- | -------------------------------------------------------------------- |
| 1        | Vale el formato actual, sin DNI ni CIF                               |
| 2        | Basta con la línea del total de cada persona que trae la exportación |
| 3        | No hay personas a tiempo parcial ni horas extraordinarias            |
| 4        | Vale registrar una pausa como salida y entrada                       |
| 5        | El convenio no pide nada más                                         |
| 6        | El bar guarda la prueba de que cada persona recibió su resumen       |

Si la respuesta 3 cambia, hay que separar las horas en la aplicación. Aquí se anotan la fecha, quién responde y lo que pide cambiar.
