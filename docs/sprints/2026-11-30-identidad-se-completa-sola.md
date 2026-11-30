# Lo que falta del profesional no es trabajo del equipo (30/11/2026)

## El pedido

Diego, ante las fichas en «Pendientes» de profesionales que no terminan la
verificación de Didit, suben credenciales que no sirven o usan documentos
extranjeros: "el proceso no debe dejarlos pendientes de nada, debe rechazarlos y
hacer que ellos hagan nuevamente la parte pendiente; no quiero ver ahí cosas que
terminan en un mail para que hagan ellos de nuevo". Aprobó el plan y los tres
textos el mismo día.

## Lo que había

En todas las fichas en revisión de ese día el paso que faltaba era del
profesional: no haber empezado la verificación, haberla dejado a medias, una
revisión de Didit (el profesional ya veía «Volver a intentar», pero nadie se lo
avisaba) o un documento cuyo número no era el DNI de la ficha. Este último caso
le llegaba al equipo como "necesita TU revisión". La credencial no frenaba a ninguna: desde el 15/11 aprueban REFEPS y
la biometría.

## Qué cambió

1. **«Pendientes» es solo lo que necesita una persona.** Lo que espera al
   profesional (`esperaAlProfesional`: sin empezar, a medias, repetir) va a una
   pestaña nueva, «Le falta un paso», y no cuenta en el globito del menú ni en
   los tableros del admin (`src/lib/medicos/pendientes-equipo.ts`).
2. **El documento que no coincide lo repite el profesional.** `pasoIdentidad`
   lo devuelve como «repetir» (antes «cruce en revisión»), su pantalla le dice
   que la verificación tiene que hacerse con su DNI argentino y `crear-sesion`
   le deja abrir una nueva. Al equipo ya no le llega el aviso, salvo que el mail
   no salga.
3. **Los avisos al profesional** (PR #599, que esperaba el OK del texto):
   «Te falta un paso…» a las 24 h del alta y cada 72 h; «Tenemos que repetir tu
   verificación…» en el momento en que no se aprueba y cada 72 h, con dos
   textos: uno por foto o documento ilegible y otro por documento que no es el
   de la ficha. Hasta los 30 días del alta. Se sacó el aviso al equipo por el
   segundo intento fallido.
4. **A los 30 días sin completarlo, la ficha se rechaza sola**
   (`src/lib/medicos/rechazo-identidad.ts`, en el cron `reconciliar-identidad`).
   Queda el rastro `rechazo_automatico_identidad` en `admin_audit_log`, sin
   administrador. No se manda un mail aparte. Su pantalla dice «Tu registro fue
   rechazado» y debajo qué le falta, con el botón para verificarse; si la
   completa, la aprobación automática la toma igual que a una en revisión; si
   el cruce de matrícula no cierra, vuelve a «Pendientes». Un rechazo o una
   suspensión del equipo no los deshace el sistema.
5. **Los 30 días son los mismos para los avisos y el rechazo**
   (`src/lib/medicos/plazo-identidad.ts`): corren desde el alta, la última
   aprobación (un aprobado que vuelve a revisión arranca de nuevo) o el 30/11,
   día en que empezaron los avisos, lo que sea último. Ninguna ficha se rechaza
   sin haber tenido sus 30 días de avisos.
6. **Un mail que no sale** suena una vez por pasada del cron y se reintenta a
   las 72 h, no en cada pasada. El aviso diario «Médicos esperando aprobación
   hace más de 24 h» ya no lista lo que espera al profesional. En la instancia
   institucional el panel queda como estaba.

## Revisión independiente

Antes del merge, un revisor aparte encontró dos defectos que bloqueaban (el
plazo contado desde el alta rechazaba a un aprobado que volvía a revisión, y
a las fichas viejas sin avisos) y varios menores; se corrigieron en la misma
rama. Lo que quedó afuera está en `DECISIONES.md` §4.

Sin migración: las columnas que se leen y escriben ya existían.

## Lo que sigue en «Pendientes»

El cruce de matrícula sin una única respuesta («Usar esta») y el DNI biométrico
para el que REFEPS no devuelve ningún profesional. Repetir la biometría no los
arregla.

## No probado

El circuito completo con una persona real (rechazo a los 30 días y vuelta con
la verificación completa): está cubierto por pruebas unitarias con datos
sintéticos.
