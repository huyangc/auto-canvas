// Terminal order in the pinned Canvas 0.1–0.5 artwork. RNL 0.3 bound a pin
// by position. Language 0.4 binds the same pin by its terminal name.
const differential = ["inp", "inn", "outp", "outn", "vp", "vn"];
const gate = ["a", "b", "c", "d", "y", "vp", "vn"];
const terminalOrder: Readonly<Record<string, readonly string[]>> = {
  $CANVAS_OPAMP_LETTERED: ["inp", "inn", "vp", "vn", "out"],
  $CANVAS_OPAMP_WIDE: ["inp", "inn", "vp", "vn", "out"],
  $CANVAS_OPAMP_WIDE_LETTERED: ["inp", "inn", "vp", "vn", "out"],
  $CANVAS_COMPARATOR_UNMARKED: ["inp", "inn", "out", "vp", "vn"],
  $CANVAS_OPAMP_DIFFERENTIAL_CROSSED: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_LETTERED: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_CROSSED_LETTERED: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_WIDE: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_WIDE_CROSSED: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_WIDE_LETTERED: differential,
  $CANVAS_OPAMP_DIFFERENTIAL_WIDE_CROSSED_LETTERED: differential,
  $CANVAS_VOLTAGE_AMPLIFIER_LETTERED: ["in", "out", "vp", "vn"],
  $CANVAS_INDUCTOR_LARGE: ["p", "n"],
  $CANVAS_SIMPLE_SWITCH: ["p", "n", "cp", "cn"],
  $CANVAS_SIMPLE_SPDT_SWITCH: ["com", "a", "b"],
  $CANVAS_PORT_FILLED: ["p"],
  $CANVAS_CURRENT_SOURCE_DIAMOND: ["p", "n"],
  $CANVAS_VCCS_DIAMOND: ["p", "n", "cp", "cn"],
  $CANVAS_CCCS_DIAMOND: ["p", "n"],
  $CANVAS_VCVS_DIAMOND: ["p", "n", "cp", "cn"],
  $CANVAS_CCVS_DIAMOND: ["p", "n"],
  $CANVAS_VCVS_CIRCLE: ["p", "n", "cp", "cn"],
  $CANVAS_VCCS_CIRCLE: ["p", "n", "cp", "cn"],
  $CANVAS_CCVS_CIRCLE: ["p", "n"],
  $CANVAS_CCCS_CIRCLE: ["p", "n"],
  $CANVAS_PULSE_VOLTAGE_SOURCE: ["p", "n"],
  $CANVAS_CHOPPER: ["inp", "inn", "outp", "outn", "ck"],
  $CANVAS_CRYSTAL: ["n1", "n2"],
  $CANVAS_AND_4INPUT: gate,
  $CANVAS_NAND_4INPUT: gate,
  $CANVAS_OR_4INPUT: gate,
  $CANVAS_NOR_4INPUT: gate,
  $CANVAS_XOR_4INPUT: gate,
  $CANVAS_XNOR_4INPUT: gate,
};

/** Render the verified historical package in the runtime's package language.
 * Only bundled package text reaches this adapter. User files keep their own
 * language version and are interpreted by the runtime.
 */
export function legacyPackageForRuntime(text: string): string {
  return text
    .replace('@VERSION("0.3")', '@VERSION("0.4")')
    .replace(
      /(\$\w+) = @DEFINE-SYMBOL\([^\n]+\) \{[\s\S]*?(?=\n  \})/gu,
      (definition: string, name: string) =>
        definition.replace(
          /(\([^()\n]+\)) @PIN\(terminal=(\d+),/gu,
          (_pin: string, at: string, number: string) => {
            const terminal = terminalOrder[name]?.[Number(number) - 1];
            if (!terminal)
              throw new Error(`Unknown historical pin ${name}:${number}`);
            return `%${terminal} = ${at} @PIN(terminal="${terminal}",`;
          },
        ),
    );
}
