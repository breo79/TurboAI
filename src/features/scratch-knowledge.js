/**
 * Scratch 3.0 / TurboWarp programming knowledge layer & runtime block discovery.
 * Combines live Blockly/VM metadata inspection with a verified fallback catalog.
 */

const BLOCKLY_VALUE_INPUT = 1;
const BLOCKLY_STATEMENT_INPUT = 3;

const shadowNum = (defaultValue = '10') => ({
  opcode: 'math_number',
  field: 'NUM',
  defaultValue: String(defaultValue)
});

const shadowPositiveNum = (defaultValue = '1') => ({
  opcode: 'math_positive_number',
  field: 'NUM',
  defaultValue: String(defaultValue)
});

const shadowWholeNum = (defaultValue = '10') => ({
  opcode: 'math_whole_number',
  field: 'NUM',
  defaultValue: String(defaultValue)
});

const shadowAngle = (defaultValue = '90') => ({
  opcode: 'math_angle',
  field: 'NUM',
  defaultValue: String(defaultValue)
});

const shadowText = (defaultValue = 'hello') => ({
  opcode: 'text',
  field: 'TEXT',
  defaultValue: String(defaultValue)
});

const shadowColour = (defaultValue = '#ff0000') => ({
  opcode: 'colour_picker',
  field: 'COLOUR',
  defaultValue: String(defaultValue)
});

const shadowMenu = (opcode, field, defaultValue = '') => ({
  opcode,
  field,
  defaultValue
});

/**
 * Verified Scratch 3.0 block catalog used as fallback when runtime Blockly
 * metadata is unavailable (e.g., when Costumes/Sounds tab is open or headless VM).
 */
export const VERIFIED_SCRATCH_BLOCKS = Object.freeze({
  // Events
  event_whenflagclicked: {
    opcode: 'event_whenflagclicked',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Hat block: runs script when the green flag is clicked.'
  },
  event_whenkeypressed: {
    opcode: 'event_whenkeypressed',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: { KEY_OPTION: { defaultValue: 'space' } },
    inputs: [],
    description: 'Hat block: runs script when the specified key is pressed.'
  },
  event_whenthisspriteclicked: {
    opcode: 'event_whenthisspriteclicked',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Hat block: runs script when this sprite is clicked.'
  },
  event_whenbackdropswitchesto: {
    opcode: 'event_whenbackdropswitchesto',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: { BACKDROP: { defaultValue: 'backdrop1' } },
    inputs: [],
    description: 'Hat block: runs script when the stage switches to a backdrop.'
  },
  event_whengreaterthan: {
    opcode: 'event_whengreaterthan',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: { WHENGREATERTHANMENU: { defaultValue: 'LOUDNESS' } },
    inputs: [{ name: 'VALUE', type: 'value', shadow: shadowNum('10') }],
    description: 'Hat block: runs when loudness or timer exceeds VALUE.'
  },
  event_whenbroadcastreceived: {
    opcode: 'event_whenbroadcastreceived',
    category: 'events',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: { BROADCAST_OPTION: { defaultValue: 'message1' } },
    inputs: [],
    description: 'Hat block: runs when the named broadcast message is received.'
  },
  event_broadcast: {
    opcode: 'event_broadcast',
    category: 'events',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'BROADCAST_INPUT', type: 'value', shadow: shadowMenu('event_broadcast_menu', 'BROADCAST_OPTION', 'message1') }],
    description: 'Sends a broadcast message without waiting.'
  },
  event_broadcastandwait: {
    opcode: 'event_broadcastandwait',
    category: 'events',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'BROADCAST_INPUT', type: 'value', shadow: shadowMenu('event_broadcast_menu', 'BROADCAST_OPTION', 'message1') }],
    description: 'Sends a broadcast message and waits until receiving scripts finish.'
  },

  // Motion
  motion_movesteps: {
    opcode: 'motion_movesteps',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'STEPS', type: 'value', shadow: shadowNum('10') }],
    description: 'Moves sprite forward STEPS in its current direction.'
  },
  motion_turnright: {
    opcode: 'motion_turnright',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DEGREES', type: 'value', shadow: shadowNum('15') }],
    description: 'Rotates sprite clockwise by DEGREES.'
  },
  motion_turnleft: {
    opcode: 'motion_turnleft',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DEGREES', type: 'value', shadow: shadowNum('15') }],
    description: 'Rotates sprite counterclockwise by DEGREES.'
  },
  motion_goto: {
    opcode: 'motion_goto',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'TO', type: 'value', shadow: shadowMenu('motion_goto_menu', 'TO', '_random_') }],
    description: 'Moves sprite to random position, mouse-pointer, or another sprite.'
  },
  motion_gotoxy: {
    opcode: 'motion_gotoxy',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'X', type: 'value', shadow: shadowNum('0') },
      { name: 'Y', type: 'value', shadow: shadowNum('0') }
    ],
    description: 'Sets sprite coordinates to (X, Y).'
  },
  motion_glideto: {
    opcode: 'motion_glideto',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'SECS', type: 'value', shadow: shadowNum('1') },
      { name: 'TO', type: 'value', shadow: shadowMenu('motion_glideto_menu', 'TO', '_random_') }
    ],
    description: 'Glides sprite smoothly over SECS to target.'
  },
  motion_glidesecstoxy: {
    opcode: 'motion_glidesecstoxy',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'SECS', type: 'value', shadow: shadowNum('1') },
      { name: 'X', type: 'value', shadow: shadowNum('0') },
      { name: 'Y', type: 'value', shadow: shadowNum('0') }
    ],
    description: 'Glides sprite smoothly over SECS to (X, Y).'
  },
  motion_pointindirection: {
    opcode: 'motion_pointindirection',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DIRECTION', type: 'value', shadow: shadowAngle('90') }],
    description: 'Points sprite in DIRECTION degrees (90 = right).'
  },
  motion_pointtowards: {
    opcode: 'motion_pointtowards',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'TOWARDS', type: 'value', shadow: shadowMenu('motion_pointtowards_menu', 'TOWARDS', '_mouse_') }],
    description: 'Points sprite toward mouse-pointer or another sprite.'
  },
  motion_changexby: {
    opcode: 'motion_changexby',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DX', type: 'value', shadow: shadowNum('10') }],
    description: 'Changes sprite X coordinate by DX.'
  },
  motion_setx: {
    opcode: 'motion_setx',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'X', type: 'value', shadow: shadowNum('0') }],
    description: 'Sets sprite X coordinate to X.'
  },
  motion_changeyby: {
    opcode: 'motion_changeyby',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DY', type: 'value', shadow: shadowNum('10') }],
    description: 'Changes sprite Y coordinate by DY.'
  },
  motion_sety: {
    opcode: 'motion_sety',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'Y', type: 'value', shadow: shadowNum('0') }],
    description: 'Sets sprite Y coordinate to Y.'
  },
  motion_ifonedgebounce: {
    opcode: 'motion_ifonedgebounce',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Bounces sprite off the stage edge if touching.'
  },
  motion_setrotationstyle: {
    opcode: 'motion_setrotationstyle',
    category: 'motion',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { STYLE: { defaultValue: 'left-right' } },
    inputs: [],
    description: 'Sets sprite rotation style (left-right, don\'t rotate, all around).'
  },
  motion_xposition: {
    opcode: 'motion_xposition',
    category: 'motion',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: current X position of sprite.'
  },
  motion_yposition: {
    opcode: 'motion_yposition',
    category: 'motion',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: current Y position of sprite.'
  },
  motion_direction: {
    opcode: 'motion_direction',
    category: 'motion',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: current direction of sprite.'
  },

  // Looks
  looks_sayforsecs: {
    opcode: 'looks_sayforsecs',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'MESSAGE', type: 'value', shadow: shadowText('Hello!') },
      { name: 'SECS', type: 'value', shadow: shadowNum('2') }
    ],
    description: 'Displays speech bubble MESSAGE for SECS seconds.'
  },
  looks_say: {
    opcode: 'looks_say',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'MESSAGE', type: 'value', shadow: shadowText('Hello!') }],
    description: 'Displays speech bubble MESSAGE.'
  },
  looks_thinkforsecs: {
    opcode: 'looks_thinkforsecs',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'MESSAGE', type: 'value', shadow: shadowText('Hmm...') },
      { name: 'SECS', type: 'value', shadow: shadowNum('2') }
    ],
    description: 'Displays thought bubble MESSAGE for SECS seconds.'
  },
  looks_think: {
    opcode: 'looks_think',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'MESSAGE', type: 'value', shadow: shadowText('Hmm...') }],
    description: 'Displays thought bubble MESSAGE.'
  },
  looks_switchcostumeto: {
    opcode: 'looks_switchcostumeto',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'COSTUME', type: 'value', shadow: shadowMenu('looks_costume', 'COSTUME', 'costume1') }],
    description: 'Switches sprite to COSTUME.'
  },
  looks_nextcostume: {
    opcode: 'looks_nextcostume',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Switches sprite to the next costume.'
  },
  looks_switchbackdropto: {
    opcode: 'looks_switchbackdropto',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'BACKDROP', type: 'value', shadow: shadowMenu('looks_backdrops', 'BACKDROP', 'backdrop1') }],
    description: 'Switches stage to BACKDROP.'
  },
  looks_nextbackdrop: {
    opcode: 'looks_nextbackdrop',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Switches stage to the next backdrop.'
  },
  looks_changesizeby: {
    opcode: 'looks_changesizeby',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'CHANGE', type: 'value', shadow: shadowNum('10') }],
    description: 'Changes sprite size by CHANGE.'
  },
  looks_setsizeto: {
    opcode: 'looks_setsizeto',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'SIZE', type: 'value', shadow: shadowNum('100') }],
    description: 'Sets sprite size to SIZE%.'
  },
  looks_changeeffectby: {
    opcode: 'looks_changeeffectby',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { EFFECT: { defaultValue: 'COLOR' } },
    inputs: [{ name: 'CHANGE', type: 'value', shadow: shadowNum('25') }],
    description: 'Changes graphic effect by CHANGE.'
  },
  looks_seteffectto: {
    opcode: 'looks_seteffectto',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { EFFECT: { defaultValue: 'COLOR' } },
    inputs: [{ name: 'VALUE', type: 'value', shadow: shadowNum('0') }],
    description: 'Sets graphic effect to VALUE.'
  },
  looks_cleargraphiceffects: {
    opcode: 'looks_cleargraphiceffects',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Clears all graphic effects.'
  },
  looks_show: {
    opcode: 'looks_show',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Shows the sprite.'
  },
  looks_hide: {
    opcode: 'looks_hide',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Hides the sprite.'
  },
  looks_gotofrontback: {
    opcode: 'looks_gotofrontback',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { FRONT_BACK: { defaultValue: 'front' } },
    inputs: [],
    description: 'Moves sprite to front or back layer.'
  },
  looks_goforwardbackwardlayers: {
    opcode: 'looks_goforwardbackwardlayers',
    category: 'looks',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { FORWARD_BACKWARD: { defaultValue: 'forward' } },
    inputs: [{ name: 'NUM', type: 'value', shadow: shadowInteger('1') }],
    description: 'Moves sprite forward or backward NUM layers.'
  },
  looks_costumenumbername: {
    opcode: 'looks_costumenumbername',
    category: 'looks',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { NUMBER_NAME: { defaultValue: 'number' } },
    inputs: [],
    description: 'Reporter: current costume number or name.'
  },
  looks_backdropnumbername: {
    opcode: 'looks_backdropnumbername',
    category: 'looks',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { NUMBER_NAME: { defaultValue: 'number' } },
    inputs: [],
    description: 'Reporter: current backdrop number or name.'
  },
  looks_size: {
    opcode: 'looks_size',
    category: 'looks',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: current sprite size %.'
  },

  // Sound
  sound_playuntildone: {
    opcode: 'sound_playuntildone',
    category: 'sound',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'SOUND_MENU', type: 'value', shadow: shadowMenu('sound_sounds_menu', 'SOUND_MENU', '') }],
    description: 'Plays sound and waits until finished.'
  },
  sound_play: {
    opcode: 'sound_play',
    category: 'sound',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'SOUND_MENU', type: 'value', shadow: shadowMenu('sound_sounds_menu', 'SOUND_MENU', '') }],
    description: 'Starts playing sound without waiting.'
  },
  sound_stopallsounds: {
    opcode: 'sound_stopallsounds',
    category: 'sound',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Stops all playing sounds.'
  },
  sound_changevolumeby: {
    opcode: 'sound_changevolumeby',
    category: 'sound',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'VOLUME', type: 'value', shadow: shadowNum('-10') }],
    description: 'Changes sprite volume by VOLUME.'
  },
  sound_setvolumeto: {
    opcode: 'sound_setvolumeto',
    category: 'sound',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'VOLUME', type: 'value', shadow: shadowNum('100') }],
    description: 'Sets sprite volume to VOLUME%.'
  },
  sound_volume: {
    opcode: 'sound_volume',
    category: 'sound',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: current sprite volume.'
  },

  // Control
  control_wait: {
    opcode: 'control_wait',
    category: 'control',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'DURATION', type: 'value', shadow: shadowPositiveNum('1') }],
    description: 'Pauses script for DURATION seconds.'
  },
  control_repeat: {
    opcode: 'control_repeat',
    category: 'control',
    shape: 'c_block',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'TIMES', type: 'value', shadow: shadowWholeNum('10') },
      { name: 'SUBSTACK', type: 'statement' }
    ],
    description: 'C-block: repeats SUBSTACK TIMES times.'
  },
  control_forever: {
    opcode: 'control_forever',
    category: 'control',
    shape: 'c_block',
    hasPrevious: true,
    hasNext: false,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'SUBSTACK', type: 'statement' }],
    description: 'C-block (end): loops SUBSTACK forever; has no next connection.'
  },
  control_if: {
    opcode: 'control_if',
    category: 'control',
    shape: 'c_block',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'CONDITION', type: 'boolean' },
      { name: 'SUBSTACK', type: 'statement' }
    ],
    description: 'C-block: runs SUBSTACK if CONDITION boolean is true.'
  },
  control_if_else: {
    opcode: 'control_if_else',
    category: 'control',
    shape: 'c_block',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'CONDITION', type: 'boolean' },
      { name: 'SUBSTACK', type: 'statement' },
      { name: 'SUBSTACK2', type: 'statement' }
    ],
    description: 'C-block: runs SUBSTACK if CONDITION is true, otherwise SUBSTACK2.'
  },
  control_wait_until: {
    opcode: 'control_wait_until',
    category: 'control',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'CONDITION', type: 'boolean' }],
    description: 'Waits until CONDITION boolean becomes true.'
  },
  control_repeat_until: {
    opcode: 'control_repeat_until',
    category: 'control',
    shape: 'c_block',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [
      { name: 'CONDITION', type: 'boolean' },
      { name: 'SUBSTACK', type: 'statement' }
    ],
    description: 'C-block: repeats SUBSTACK until CONDITION becomes true.'
  },
  control_stop: {
    opcode: 'control_stop',
    category: 'control',
    shape: 'cap',
    hasPrevious: true,
    hasNext: false,
    hasOutput: false,
    fields: { STOP_OPTION: { defaultValue: 'all' } },
    inputs: [],
    description: 'Stops all scripts, this script, or other scripts in sprite.'
  },
  control_start_as_clone: {
    opcode: 'control_start_as_clone',
    category: 'control',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Hat block: runs when a clone of this sprite is created.'
  },
  control_create_clone_of: {
    opcode: 'control_create_clone_of',
    category: 'control',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'CLONE_OPTION', type: 'value', shadow: shadowMenu('control_create_clone_of_menu', 'CLONE_OPTION', '_myself_') }],
    description: 'Creates a clone of self or another sprite.'
  },
  control_delete_this_clone: {
    opcode: 'control_delete_this_clone',
    category: 'control',
    shape: 'cap',
    hasPrevious: true,
    hasNext: false,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Deletes the current clone.'
  },

  // Sensing
  sensing_touchingobject: {
    opcode: 'sensing_touchingobject',
    category: 'sensing',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [{ name: 'TOUCHINGOBJECTMENU', type: 'value', shadow: shadowMenu('sensing_touchingobjectmenu', 'TOUCHINGOBJECTMENU', '_mouse_') }],
    description: 'Boolean: true if sprite is touching mouse-pointer, edge, or sprite.'
  },
  sensing_touchingcolor: {
    opcode: 'sensing_touchingcolor',
    category: 'sensing',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [{ name: 'COLOR', type: 'value', shadow: shadowColour('#ff0000') }],
    description: 'Boolean: true if sprite is touching COLOR.'
  },
  sensing_distanceto: {
    opcode: 'sensing_distanceto',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [{ name: 'DISTANCETOMENU', type: 'value', shadow: shadowMenu('sensing_distancetomenu', 'DISTANCETOMENU', '_mouse_') }],
    description: 'Reporter: distance to mouse-pointer or another sprite.'
  },
  sensing_askandwait: {
    opcode: 'sensing_askandwait',
    category: 'sensing',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'QUESTION', type: 'value', shadow: shadowText("What's your name?") }],
    description: 'Prompts user with QUESTION and waits for input.'
  },
  sensing_answer: {
    opcode: 'sensing_answer',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: {},
    inputs: [],
    description: 'Reporter: most recent ask-and-wait answer.'
  },
  sensing_keypressed: {
    opcode: 'sensing_keypressed',
    category: 'sensing',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [{ name: 'KEY_OPTION', type: 'value', shadow: shadowMenu('sensing_keyoptions', 'KEY_OPTION', 'space') }],
    description: 'Boolean: true while KEY_OPTION key is held down.'
  },
  sensing_mousedown: {
    opcode: 'sensing_mousedown',
    category: 'sensing',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [],
    description: 'Boolean: true while primary mouse button is pressed.'
  },
  sensing_mousex: {
    opcode: 'sensing_mousex',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: mouse X position on stage.'
  },
  sensing_mousey: {
    opcode: 'sensing_mousey',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: mouse Y position on stage.'
  },
  sensing_timer: {
    opcode: 'sensing_timer',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [],
    description: 'Reporter: elapsed seconds on project timer.'
  },
  sensing_resettimer: {
    opcode: 'sensing_resettimer',
    category: 'sensing',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Resets project timer to 0.'
  },
  sensing_of: {
    opcode: 'sensing_of',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { PROPERTY: { defaultValue: 'x position' } },
    inputs: [{ name: 'OBJECT', type: 'value', shadow: shadowMenu('sensing_of_object_menu', 'OBJECT', '_stage_') }],
    description: 'Reporter: reads a property or variable of Stage or another sprite.'
  },
  sensing_current: {
    opcode: 'sensing_current',
    category: 'sensing',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { CURRENTMENU: { defaultValue: 'YEAR' } },
    inputs: [],
    description: 'Reporter: current year, month, date, day, hour, minute, or second.'
  },

  // Operators
  operator_add: {
    opcode: 'operator_add',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'NUM1', type: 'value', shadow: shadowNum('') },
      { name: 'NUM2', type: 'value', shadow: shadowNum('') }
    ],
    description: 'Reporter: NUM1 + NUM2.'
  },
  operator_subtract: {
    opcode: 'operator_subtract',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'NUM1', type: 'value', shadow: shadowNum('') },
      { name: 'NUM2', type: 'value', shadow: shadowNum('') }
    ],
    description: 'Reporter: NUM1 - NUM2.'
  },
  operator_multiply: {
    opcode: 'operator_multiply',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'NUM1', type: 'value', shadow: shadowNum('') },
      { name: 'NUM2', type: 'value', shadow: shadowNum('') }
    ],
    description: 'Reporter: NUM1 * NUM2.'
  },
  operator_divide: {
    opcode: 'operator_divide',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'NUM1', type: 'value', shadow: shadowNum('') },
      { name: 'NUM2', type: 'value', shadow: shadowNum('') }
    ],
    description: 'Reporter: NUM1 / NUM2.'
  },
  operator_random: {
    opcode: 'operator_random',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'FROM', type: 'value', shadow: shadowNum('1') },
      { name: 'TO', type: 'value', shadow: shadowNum('10') }
    ],
    description: 'Reporter: random number between FROM and TO.'
  },
  operator_gt: {
    opcode: 'operator_gt',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'OPERAND1', type: 'value', shadow: shadowText('') },
      { name: 'OPERAND2', type: 'value', shadow: shadowText('50') }
    ],
    description: 'Boolean: OPERAND1 > OPERAND2.'
  },
  operator_lt: {
    opcode: 'operator_lt',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'OPERAND1', type: 'value', shadow: shadowText('') },
      { name: 'OPERAND2', type: 'value', shadow: shadowText('50') }
    ],
    description: 'Boolean: OPERAND1 < OPERAND2.'
  },
  operator_equals: {
    opcode: 'operator_equals',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'OPERAND1', type: 'value', shadow: shadowText('') },
      { name: 'OPERAND2', type: 'value', shadow: shadowText('50') }
    ],
    description: 'Boolean: OPERAND1 == OPERAND2.'
  },
  operator_and: {
    opcode: 'operator_and',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'OPERAND1', type: 'boolean' },
      { name: 'OPERAND2', type: 'boolean' }
    ],
    description: 'Boolean: OPERAND1 AND OPERAND2.'
  },
  operator_or: {
    opcode: 'operator_or',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'OPERAND1', type: 'boolean' },
      { name: 'OPERAND2', type: 'boolean' }
    ],
    description: 'Boolean: OPERAND1 OR OPERAND2.'
  },
  operator_not: {
    opcode: 'operator_not',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [{ name: 'OPERAND', type: 'boolean' }],
    description: 'Boolean: logical NOT of OPERAND.'
  },
  operator_join: {
    opcode: 'operator_join',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: {},
    inputs: [
      { name: 'STRING1', type: 'value', shadow: shadowText('apple ') },
      { name: 'STRING2', type: 'value', shadow: shadowText('banana') }
    ],
    description: 'Reporter: concatenates STRING1 and STRING2.'
  },
  operator_letter_of: {
    opcode: 'operator_letter_of',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: {},
    inputs: [
      { name: 'LETTER', type: 'value', shadow: shadowWholeNum('1') },
      { name: 'STRING', type: 'value', shadow: shadowText('apple') }
    ],
    description: 'Reporter: 1-based LETTER character of STRING.'
  },
  operator_length: {
    opcode: 'operator_length',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [{ name: 'STRING', type: 'value', shadow: shadowText('apple') }],
    description: 'Reporter: length of STRING.'
  },
  operator_contains: {
    opcode: 'operator_contains',
    category: 'operators',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: {},
    inputs: [
      { name: 'STRING1', type: 'value', shadow: shadowText('apple') },
      { name: 'STRING2', type: 'value', shadow: shadowText('a') }
    ],
    description: 'Boolean: true if STRING1 contains STRING2.'
  },
  operator_mod: {
    opcode: 'operator_mod',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [
      { name: 'NUM1', type: 'value', shadow: shadowNum('') },
      { name: 'NUM2', type: 'value', shadow: shadowNum('') }
    ],
    description: 'Reporter: NUM1 modulo NUM2.'
  },
  operator_round: {
    opcode: 'operator_round',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: {},
    inputs: [{ name: 'NUM', type: 'value', shadow: shadowNum('') }],
    description: 'Reporter: rounds NUM to nearest integer.'
  },
  operator_mathop: {
    opcode: 'operator_mathop',
    category: 'operators',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { OPERATOR: { defaultValue: 'abs' } },
    inputs: [{ name: 'NUM', type: 'value', shadow: shadowNum('') }],
    description: 'Reporter: math function (abs, floor, ceiling, sqrt, sin, cos, etc.) of NUM.'
  },

  // Variables & Lists
  data_variable: {
    opcode: 'data_variable',
    category: 'variables',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { VARIABLE: { defaultValue: 'my variable' } },
    inputs: [],
    description: 'Reporter: value of VARIABLE.'
  },
  data_setvariableto: {
    opcode: 'data_setvariableto',
    category: 'variables',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { VARIABLE: { defaultValue: 'my variable' } },
    inputs: [{ name: 'VALUE', type: 'value', shadow: shadowText('0') }],
    description: 'Sets VARIABLE to VALUE.'
  },
  data_changevariableby: {
    opcode: 'data_changevariableby',
    category: 'variables',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { VARIABLE: { defaultValue: 'my variable' } },
    inputs: [{ name: 'VALUE', type: 'value', shadow: shadowNum('1') }],
    description: 'Changes VARIABLE by VALUE.'
  },
  data_showvariable: {
    opcode: 'data_showvariable',
    category: 'variables',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { VARIABLE: { defaultValue: 'my variable' } },
    inputs: [],
    description: 'Shows variable monitor on stage.'
  },
  data_hidevariable: {
    opcode: 'data_hidevariable',
    category: 'variables',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { VARIABLE: { defaultValue: 'my variable' } },
    inputs: [],
    description: 'Hides variable monitor on stage.'
  },
  data_listcontents: {
    opcode: 'data_listcontents',
    category: 'lists',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [],
    description: 'Reporter: contents of LIST.'
  },
  data_addtolist: {
    opcode: 'data_addtolist',
    category: 'lists',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [{ name: 'ITEM', type: 'value', shadow: shadowText('thing') }],
    description: 'Appends ITEM to LIST.'
  },
  data_deleteoflist: {
    opcode: 'data_deleteoflist',
    category: 'lists',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [{ name: 'INDEX', type: 'value', shadow: shadowInteger('1') }],
    description: 'Deletes item at INDEX from LIST.'
  },
  data_deletealloflist: {
    opcode: 'data_deletealloflist',
    category: 'lists',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [],
    description: 'Deletes all items from LIST.'
  },
  data_insertatlist: {
    opcode: 'data_insertatlist',
    category: 'lists',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [
      { name: 'ITEM', type: 'value', shadow: shadowText('thing') },
      { name: 'INDEX', type: 'value', shadow: shadowInteger('1') }
    ],
    description: 'Inserts ITEM at INDEX into LIST.'
  },
  data_replaceitemoflist: {
    opcode: 'data_replaceitemoflist',
    category: 'lists',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [
      { name: 'INDEX', type: 'value', shadow: shadowInteger('1') },
      { name: 'ITEM', type: 'value', shadow: shadowText('thing') }
    ],
    description: 'Replaces item at INDEX in LIST with ITEM.'
  },
  data_itemoflist: {
    opcode: 'data_itemoflist',
    category: 'lists',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [{ name: 'INDEX', type: 'value', shadow: shadowInteger('1') }],
    description: 'Reporter: item at INDEX of LIST.'
  },
  data_lengthoflist: {
    opcode: 'data_lengthoflist',
    category: 'lists',
    shape: 'reporter',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [],
    description: 'Reporter: number of items in LIST.'
  },
  data_listcontainsitem: {
    opcode: 'data_listcontainsitem',
    category: 'lists',
    shape: 'boolean',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Boolean',
    fields: { LIST: { defaultValue: 'my list' } },
    inputs: [{ name: 'ITEM', type: 'value', shadow: shadowText('thing') }],
    description: 'Boolean: true if LIST contains ITEM.'
  },

  // Custom Procedures
  procedures_definition: {
    opcode: 'procedures_definition',
    category: 'procedures',
    shape: 'hat',
    hasPrevious: false,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [{ name: 'custom_block', type: 'value' }],
    description: 'Hat block: defines a custom My Blocks procedure.'
  },
  procedures_prototype: {
    opcode: 'procedures_prototype',
    category: 'procedures',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Internal prototype block attached to procedures_definition.'
  },
  procedures_call: {
    opcode: 'procedures_call',
    category: 'procedures',
    shape: 'command',
    hasPrevious: true,
    hasNext: true,
    hasOutput: false,
    fields: {},
    inputs: [],
    description: 'Calls a custom My Blocks procedure.'
  },

  // Common Shadow Blocks
  math_number: {
    opcode: 'math_number',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { NUM: { defaultValue: '0' } },
    inputs: [],
    description: 'Numeric shadow input block.'
  },
  math_positive_number: {
    opcode: 'math_positive_number',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { NUM: { defaultValue: '1' } },
    inputs: [],
    description: 'Positive number shadow input block.'
  },
  math_whole_number: {
    opcode: 'math_whole_number',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { NUM: { defaultValue: '10' } },
    inputs: [],
    description: 'Whole number shadow input block.'
  },
  math_integer: {
    opcode: 'math_integer',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { NUM: { defaultValue: '1' } },
    inputs: [],
    description: 'Integer shadow input block.'
  },
  math_angle: {
    opcode: 'math_angle',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Number',
    fields: { NUM: { defaultValue: '90' } },
    inputs: [],
    description: 'Angle shadow input block.'
  },
  text: {
    opcode: 'text',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { TEXT: { defaultValue: '' } },
    inputs: [],
    description: 'Text shadow input block.'
  },
  colour_picker: {
    opcode: 'colour_picker',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'Colour',
    fields: { COLOUR: { defaultValue: '#ff0000' } },
    inputs: [],
    description: 'Color picker shadow input block.'
  },
  motion_goto_menu: {
    opcode: 'motion_goto_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { TO: { defaultValue: '_random_' } },
    inputs: [],
    description: 'Target dropdown shadow for motion_goto.'
  },
  motion_glideto_menu: {
    opcode: 'motion_glideto_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { TO: { defaultValue: '_random_' } },
    inputs: [],
    description: 'Target dropdown shadow for motion_glideto.'
  },
  motion_pointtowards_menu: {
    opcode: 'motion_pointtowards_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { TOWARDS: { defaultValue: '_mouse_' } },
    inputs: [],
    description: 'Target dropdown shadow for motion_pointtowards.'
  },
  control_create_clone_of_menu: {
    opcode: 'control_create_clone_of_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { CLONE_OPTION: { defaultValue: '_myself_' } },
    inputs: [],
    description: 'Target dropdown shadow for control_create_clone_of.'
  },
  sensing_touchingobjectmenu: {
    opcode: 'sensing_touchingobjectmenu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { TOUCHINGOBJECTMENU: { defaultValue: '_mouse_' } },
    inputs: [],
    description: 'Target dropdown shadow for sensing_touchingobject.'
  },
  sensing_distancetomenu: {
    opcode: 'sensing_distancetomenu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { DISTANCETOMENU: { defaultValue: '_mouse_' } },
    inputs: [],
    description: 'Target dropdown shadow for sensing_distanceto.'
  },
  sensing_keyoptions: {
    opcode: 'sensing_keyoptions',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { KEY_OPTION: { defaultValue: 'space' } },
    inputs: [],
    description: 'Key dropdown shadow for sensing_keypressed.'
  },
  sensing_of_object_menu: {
    opcode: 'sensing_of_object_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { OBJECT: { defaultValue: '_stage_' } },
    inputs: [],
    description: 'Object dropdown shadow for sensing_of.'
  },
  looks_costume: {
    opcode: 'looks_costume',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { COSTUME: { defaultValue: 'costume1' } },
    inputs: [],
    description: 'Costume dropdown shadow for looks_switchcostumeto.'
  },
  looks_backdrops: {
    opcode: 'looks_backdrops',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { BACKDROP: { defaultValue: 'backdrop1' } },
    inputs: [],
    description: 'Backdrop dropdown shadow for looks_switchbackdropto.'
  },
  sound_sounds_menu: {
    opcode: 'sound_sounds_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { SOUND_MENU: { defaultValue: '' } },
    inputs: [],
    description: 'Sound dropdown shadow for sound_play / sound_playuntildone.'
  },
  event_broadcast_menu: {
    opcode: 'event_broadcast_menu',
    category: 'shadow',
    shape: 'shadow',
    hasPrevious: false,
    hasNext: false,
    hasOutput: true,
    outputType: 'String',
    fields: { BROADCAST_OPTION: { defaultValue: 'message1' } },
    inputs: [],
    description: 'Broadcast dropdown shadow.'
  }
});

// Fix internal helper call reference in looks_goforwardbackwardlayers & data_*
function shadowInteger(v) {
  return shadowInt(v);
}
function shadowInt(v = '1') {
  return { opcode: 'math_integer', field: 'NUM', defaultValue: String(v) };
}

export const SCRATCH_PROGRAMMING_GUIDE = [
  'Scratch / TurboWarp Block Architecture:',
  '- Block shapes & connections:',
  '  * Hat blocks (e.g., event_whenflagclicked, event_whenkeypressed) start scripts: no previousConnection, has nextConnection.',
  '  * Command/stack blocks have both previousConnection and nextConnection.',
  '  * C-shaped blocks (control_forever, control_repeat, control_if, control_if_else, control_repeat_until) hold nested stacks inside statement inputs (SUBSTACK, and SUBSTACK2 for if-else).',
  '  * End/cap blocks (control_forever, control_stop, control_delete_this_clone) have previousConnection but NO nextConnection (nothing attaches after them).',
  '  * Reporter blocks (outputConnection, round/string/number) fit inside value inputs; Boolean blocks (outputConnection, hexagonal) fit inside boolean inputs.',
  '  * Shadow blocks (math_number, text, dropdown menus) provide default inline values inside value inputs.',
  '- CRITICAL Connection Distinction (never confuse these!):',
  '  * "next": attaches a block BELOW the parent block (vertical sequence AFTER a block finishes).',
  '  * "statement": attaches a stack INSIDE a C-block mouth (inputName "SUBSTACK" or "SUBSTACK2"). Putting a block on "next" of control_if puts it AFTER the if, NOT inside it!',
  '  * "boolean": attaches a hexagonal Boolean reporter into a boolean input (e.g. control_if CONDITION).',
  '  * "value": attaches a reporter block into a value input (e.g. DX, STEPS, DEGREES, KEY_OPTION). Shadow dropdown menus like sensing_keypressed KEY_OPTION can be set directly as literal inputs (e.g. inputs: {"KEY_OPTION": "left arrow"}).',
  '- Rotation convention: "counterclockwise" / "left" is motion_turnleft (DEGREES); "clockwise" / "right" is motion_turnright (DEGREES).',
  '- Workspace Tool Discipline:',
  '  * NEVER invent opcodes or input names. Always use discover_blocks / inspect_workspace first if unsure.',
  '  * For multi-block or nested scripts, prefer build_script with an explicit structured plan (script -> statements/inputs/next) so dependency creation, slot verification, and controlled repair run together.',
  '  * If building block-by-block, always specify connectionType ("statement", "boolean", "value", or "next") and inputName accurately, and run verify_script / inspect_script afterwards.',
  '  * NEVER claim a block is inside an if/forever/repeat block unless the live workspace inspection or verify_script result explicitly confirms SUBSTACK/SUBSTACK2 ownership.',
  '  * If a connection, repair, or verification fails, report the actual workspace state and what failed honestly.'
].join('\n');

function inferCategoryFromOpcode(opcode) {
  const prefix = String(opcode || '').split('_')[0];
  const map = {
    event: 'events',
    motion: 'motion',
    looks: 'looks',
    sound: 'sound',
    control: 'control',
    sensing: 'sensing',
    operator: 'operators',
    data: 'variables',
    procedures: 'procedures'
  };
  return map[prefix] || 'extension';
}

function inferShape({ hasPrevious, hasNext, hasOutput, outputType, inputs, isShadow }) {
  if (isShadow) return 'shadow';
  if (hasOutput) {
    return outputType === 'Boolean' ? 'boolean' : 'reporter';
  }
  if (!hasPrevious && hasNext) return 'hat';
  if (inputs.some((inp) => inp.type === 'statement')) return 'c_block';
  if (hasPrevious && !hasNext) return 'cap';
  return 'command';
}

function extractFieldsFromBlockInstance(block) {
  const fields = {};
  if (!Array.isArray(block?.inputList)) return fields;
  for (const input of block.inputList) {
    if (!Array.isArray(input?.fieldRow)) continue;
    for (const field of input.fieldRow) {
      if (!field?.name) continue;
      const info = {
        defaultValue: typeof field.getValue === 'function' ? field.getValue() : field.value_ ?? ''
      };
      if (typeof field.getOptions === 'function') {
        try {
          const opts = field.getOptions();
          if (Array.isArray(opts)) {
            info.options = opts.slice(0, 20).map((o) => (Array.isArray(o) ? o[1] : o));
          }
        } catch {
          // Ignore dynamic option errors outside full DOM
        }
      }
      fields[field.name] = info;
    }
  }
  return fields;
}

function extractShadowFromConnection(connection) {
  const target = connection?.targetBlock?.();
  if (!target) return null;
  const fields = extractFieldsFromBlockInstance(target);
  const firstField = Object.keys(fields)[0];
  return {
    opcode: target.type,
    field: firstField || null,
    defaultValue: firstField ? String(fields[firstField].defaultValue ?? '') : ''
  };
}

function isBooleanCheck(check) {
  if (typeof check === 'string') return check === 'Boolean';
  return Array.isArray(check) && check.includes('Boolean');
}

function getCheckTypeName(check, fallback = null) {
  if (typeof check === 'string' && check) return check;
  if (Array.isArray(check) && check.length > 0) return check[0];
  return fallback;
}

function extractInputsFromBlockInstance(block, fallbackInputs = []) {
  const inputs = [];
  if (!Array.isArray(block?.inputList)) return inputs;

  for (const input of block.inputList) {
    if (!input?.name) continue;
    const fb = Array.isArray(fallbackInputs)
      ? fallbackInputs.find((item) => item?.name === input.name)
      : null;

    if (input.type === BLOCKLY_STATEMENT_INPUT) {
      inputs.push({ name: input.name, type: 'statement' });
    } else if (input.type === BLOCKLY_VALUE_INPUT) {
      const check = input.connection?.check_;
      const isBoolean = isBooleanCheck(check) || fb?.type === 'boolean';
      const shadow = extractShadowFromConnection(input.connection) || fb?.shadow || null;
      inputs.push({
        name: input.name,
        type: isBoolean ? 'boolean' : 'value',
        ...(shadow ? { shadow } : {})
      });
    }
  }
  return inputs;
}

/**
 * Runtime-first Scratch block knowledge and discovery service.
 */
export class ScratchKnowledge {
  constructor({ getBlockly = null, getVm = () => globalThis.Scratch?.vm || null } = {}) {
    this._getBlockly = getBlockly;
    this._getVm = getVm;
  }

  getBlocklySync() {
    if (typeof this._getBlockly === 'function') {
      const candidate = this._getBlockly();
      if (candidate && typeof candidate.then !== 'function') {
        return candidate;
      }
    }
    return globalThis.ScratchBlocks || null;
  }

  async resolveBlockly() {
    const sync = this.getBlocklySync();
    if (sync) return sync;

    if (typeof this._getBlockly === 'function') {
      try {
        const res = this._getBlockly();
        if (res && typeof res.then === 'function') {
          return await Promise.race([
            res,
            new Promise((resolve) => setTimeout(() => resolve(null), 50))
          ]);
        }
        return res || null;
      } catch {
        return null;
      }
    }
    return null;
  }

  _findFlyoutBlock(Blockly, opcode) {
    try {
      const ws = Blockly?.getMainWorkspace?.();
      const flyoutWs = ws?.getFlyout?.()?.getWorkspace?.();
      const topBlocks = flyoutWs?.getTopBlocks?.(false) || [];
      for (const block of topBlocks) {
        if (block?.type === opcode) return block;
        if (typeof block?.getDescendants === 'function') {
          const match = block.getDescendants(false).find((b) => b?.type === opcode);
          if (match) return match;
        }
      }
    } catch {
      // Ignore if flyout is not ready
    }
    return null;
  }

  _collectRuntimeOpcodes(Blockly) {
    const set = new Set();
    try {
      const ws = Blockly?.getMainWorkspace?.();
      const flyoutWs = ws?.getFlyout?.()?.getWorkspace?.();
      const topBlocks = flyoutWs?.getTopBlocks?.(false) || [];
      for (const b of topBlocks) {
        if (b?.type) set.add(b.type);
      }
    } catch {
      // Ignore flyout errors
    }

    if (Blockly?.Blocks && typeof Blockly.Blocks === 'object') {
      for (const key of Object.keys(Blockly.Blocks)) {
        if (Blockly.Blocks[key]) set.add(key);
      }
    }

    const vm = this._getVm?.();
    if (Array.isArray(vm?.runtime?._blockInfo)) {
      for (const ext of vm.runtime._blockInfo) {
        if (!Array.isArray(ext?.blocks)) continue;
        for (const b of ext.blocks) {
          if (b?.info?.opcode && ext.id) {
            set.add(`${ext.id}_${b.info.opcode}`);
          }
        }
      }
    }
    return set;
  }

  _discoverFromVmExtension(opcode) {
    const vm = this._getVm?.();
    const blockInfos = vm?.runtime?._blockInfo;
    if (!Array.isArray(blockInfos)) return null;

    for (const ext of blockInfos) {
      if (!Array.isArray(ext?.blocks)) continue;
      for (const entry of ext.blocks) {
        const fullOpcode = entry?.info?.opcode ? `${ext.id}_${entry.info.opcode}` : '';
        if (fullOpcode !== opcode) continue;

        const blockType = String(entry.info.blockType || 'command').toLowerCase();
        const isReporter = blockType === 'reporter';
        const isBoolean = blockType === 'boolean';
        const isHat = blockType === 'hat' || blockType === 'event';
        const args = entry.info.arguments || {};

        const inputs = Object.entries(args).map(([name, arg]) => ({
          name,
          type: String(arg?.type || '').toLowerCase() === 'boolean' ? 'boolean' : 'value',
          shadow:
            String(arg?.type || '').toLowerCase() === 'number'
              ? shadowNum(arg?.defaultValue ?? '10')
              : shadowText(arg?.defaultValue ?? '')
        }));

        return {
          opcode,
          source: 'vm-extension',
          category: ext.id || 'extension',
          shape: isBoolean ? 'boolean' : isReporter ? 'reporter' : isHat ? 'hat' : 'command',
          hasPrevious: !isHat && !isReporter && !isBoolean,
          hasNext: !isReporter && !isBoolean,
          hasOutput: isReporter || isBoolean,
          outputType: isBoolean ? 'Boolean' : isReporter ? 'String' : null,
          fields: {},
          inputs,
          description: entry.info.text || `Extension block (${ext.name || ext.id})`
        };
      }
    }
    return null;
  }

  /**
   * Discover a single block's structure using live runtime metadata first,
   * falling back to verified Scratch 3.0 definitions. Returns null for unknown opcodes.
   */
  discoverBlock(opcode) {
    if (!opcode || typeof opcode !== 'string') return null;
    const clean = opcode.trim();
    if (!clean) return null;

    const Blockly = this.getBlocklySync();
    const fallback = VERIFIED_SCRATCH_BLOCKS[clean] || null;

    // 1. Live flyout prototype block gives exact connections, inputs & shadow blocks
    const flyoutBlock = Blockly ? this._findFlyoutBlock(Blockly, clean) : null;
    if (flyoutBlock) {
      const hasPrevious = Boolean(flyoutBlock.previousConnection);
      const hasNext = Boolean(flyoutBlock.nextConnection);
      const hasOutput = Boolean(flyoutBlock.outputConnection);
      const outputType = getCheckTypeName(
        flyoutBlock.outputConnection?.check_,
        fallback?.outputType || null
      );
      const inputs = extractInputsFromBlockInstance(flyoutBlock, fallback?.inputs || []);
      const fields = extractFieldsFromBlockInstance(flyoutBlock);
      const isShadow = typeof flyoutBlock.isShadow === 'function' ? flyoutBlock.isShadow() : false;

      return {
        opcode: clean,
        source: 'runtime-flyout',
        category: fallback?.category || inferCategoryFromOpcode(clean),
        shape: inferShape({ hasPrevious, hasNext, hasOutput, outputType, inputs, isShadow }),
        hasPrevious,
        hasNext,
        hasOutput,
        outputType,
        fields: Object.keys(fields).length > 0 ? fields : fallback?.fields || {},
        inputs: inputs.length > 0 ? inputs : fallback?.inputs || [],
        description: fallback?.description || `Runtime-discovered block ${clean}`
      };
    }

    // 2. Registered in ScratchBlocks.Blocks[opcode]
    if (Blockly?.Blocks?.[clean]) {
      if (fallback) {
        return { ...fallback, source: 'runtime-registry' };
      }
      const vmExt = this._discoverFromVmExtension(clean);
      if (vmExt) {
        return { ...vmExt, source: 'runtime-registry' };
      }
      return {
        opcode: clean,
        source: 'runtime-registry',
        category: inferCategoryFromOpcode(clean),
        shape: 'command',
        hasPrevious: true,
        hasNext: true,
        hasOutput: false,
        outputType: null,
        fields: {},
        inputs: [],
        description: `Registered ScratchBlocks definition: ${clean}`
      };
    }

    // 3. VM extension metadata
    const vmExt = this._discoverFromVmExtension(clean);
    if (vmExt) return vmExt;

    // 4. Verified Scratch 3.0 fallback
    if (fallback) {
      return { ...fallback, source: 'verified-fallback' };
    }

    return null;
  }

  isSupportedOpcode(opcode) {
    return this.discoverBlock(opcode) !== null;
  }

  getInputDefinition(opcode, inputName) {
    const def = this.discoverBlock(opcode);
    if (!def || !inputName) return null;
    return def.inputs.find((i) => i.name === inputName) || null;
  }

  getStatementInputs(opcode) {
    const def = this.discoverBlock(opcode);
    if (!def) return [];
    return def.inputs.filter((i) => i.type === 'statement');
  }

  listBlocks({ category = '', search = '', includeShadows = false, limit = 40 } = {}) {
    const Blockly = this.getBlocklySync();
    const runtimeOpcodes = this._collectRuntimeOpcodes(Blockly);
    const allOpcodes = new Set([...Object.keys(VERIFIED_SCRATCH_BLOCKS), ...runtimeOpcodes]);

    const catFilter = String(category || '').trim().toLowerCase();
    const searchFilter = String(search || '').trim().toLowerCase();
    const results = [];

    for (const opcode of allOpcodes) {
      const def = this.discoverBlock(opcode);
      if (!def) continue;
      if (!includeShadows && def.shape === 'shadow') continue;
      if (catFilter && def.category.toLowerCase() !== catFilter) continue;

      if (searchFilter) {
        const hay = `${def.opcode} ${def.category} ${def.description}`.toLowerCase();
        if (!hay.includes(searchFilter)) continue;
      }

      results.push({
        opcode: def.opcode,
        source: def.source,
        category: def.category,
        shape: def.shape,
        hasPrevious: def.hasPrevious,
        hasNext: def.hasNext,
        hasOutput: def.hasOutput,
        fields: Object.keys(def.fields),
        inputs: def.inputs.map((i) => ({ name: i.name, type: i.type })),
        description: def.description
      });

      if (results.length >= limit) break;
    }

    return results;
  }
}
