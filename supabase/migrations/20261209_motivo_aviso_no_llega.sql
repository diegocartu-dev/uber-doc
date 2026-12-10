-- `aviso_no_llega`: el pedido de consulta inmediata se liberó porque WhatsApp
-- rechazó el número del profesional (09/12/2026, `liberarPedidoSinAviso`).
--
-- No es `sin_respuesta_plazo`: ahí pasaron los 10 minutos y nadie respondió; acá
-- el aviso no le podía llegar y el pedido se libera en segundos. El motivo dice
-- lo que pasó (regla del 24/08), y los reportes no lo mezclan con la falta de
-- profesionales.
--
-- ORDEN: antes del código. Con el CHECK viejo el UPDATE falla (23514) y el
-- pedido no se libera.
--
-- Solo la base principal: en la institucional `consultas` no tiene este CHECK
-- (verificado el 09/12) y la consulta inmediata nace `pagada`, así que este
-- camino no corre. El nombre del CHECK se leyó de `pg_constraint`.
--
-- Aditiva y reentrante: solo ensancha el CHECK.
ALTER TABLE consultas DROP CONSTRAINT IF EXISTS consultas_resolucion_motivo_valida;
ALTER TABLE consultas ADD CONSTRAINT consultas_resolucion_motivo_valida CHECK (
  resolucion_motivo IS NULL OR resolucion_motivo = ANY (ARRAY[
    'retiro_paciente',
    'cambio_profesional',
    'cancelo_profesional',
    'cancelacion_admin',
    'sin_respuesta_plazo',
    'sin_pago_plazo',
    'aviso_no_llega'
  ])
);
