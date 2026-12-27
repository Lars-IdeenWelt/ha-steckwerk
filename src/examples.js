/** Beispiele zum Loslegen. Geräte sind absichtlich leer, die Problemliste führt zu ihnen. */
const block = (type, fields = {}, inputs = {}, more = {}) => ({
  type, fields, inputs: Object.fromEntries(Object.entries(inputs).map(([k, b]) => [k, {block: b}])), ...more,
});
const seq = (...l) => l.reduceRight((next, b) => next ? {...b, next: {block: next}} : b, null);
const n = (v) => block('math_number', {NUM: v});
const t = (v) => block('text', {TEXT: v});
const start = (MODE, inputs) => ({blocks: {languageVersion: 0, blocks: [block('ha_when', {MODE}, inputs, {x: 30, y: 30, deletable: false})]}});

export const EXAMPLES = [
  {
    name: 'Licht bei Bewegung',
    text: 'Nur wenn es dunkel ist, und drei Minuten nach der letzten Bewegung wieder aus',
    workspace: start('restart', {
      TRIGGERS: block('ha_t_state', {STATE: 'on'}),
      COND: block('ha_c_sun', {STATE: 'below_horizon'}),
      DO: seq(
        block('ha_a_light', {}, {VALUE: n(60)}),
        block('ha_a_wait_until', {STATE: 'off', TIMEOUT: 0}),
        block('ha_a_wait', {UNIT: 'minutes'}, {VALUE: n(3)}),
        block('ha_a_switch', {OP: 'turn_off'}),
      ),
    }),
  },
  {
    name: 'Rollläden morgens und abends',
    text: 'Um 7 Uhr öffnen, bei Sonnenuntergang schließen',
    workspace: start('single', {
      TRIGGERS: seq(block('ha_t_time', {TIME: '07:00'}, {}, {id: 'morgens'}), block('ha_t_sun', {EVENT: 'sunset', OFFSET: 0})),
      DO: block('controls_if', {}, {
        IF0: block('ha_c_trigger', {TRIGGER: 'morgens'}),
        DO0: block('ha_a_cover', {OP: 'open_cover'}),
        ELSE: block('ha_a_cover', {OP: 'close_cover'}),
      }, {extraState: {hasElse: true}}),
    }),
  },
  {
    name: 'Erinnerung: Fenster offen',
    text: 'Nachricht, wenn ein Fenster länger als zehn Minuten offen steht',
    workspace: start('single', {
      TRIGGERS: block('ha_t_state', {STATE: 'on', FOR: 10, UNIT: 'minutes'}),
      DO: block('ha_a_notify', {}, {MESSAGE: block('text_join', {}, {ADD0: block('ha_v_trigger', {WHAT: 'name'}), ADD1: t(' ist seit 10 Minuten offen.')}, {extraState: {itemCount: 2}})}),
    }),
  },
  {
    name: 'Waschmaschine ist fertig',
    text: 'Nachricht, wenn der Stromverbrauch unter 5 Watt fällt',
    workspace: start('single', {
      TRIGGERS: block('ha_t_numeric', {OP: 'below', VALUE: 5, FOR: 3, UNIT: 'minutes'}),
      DO: block('ha_a_notify', {}, {MESSAGE: t('Die Waschmaschine ist fertig.')}),
    }),
  },
];
