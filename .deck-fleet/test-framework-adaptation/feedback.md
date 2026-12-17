LESSON: Kit lessons 33-35 (diff gutter at 390, topic select width, header counter gap) were not in the pilot CSS when built; I appended the CSS and split `#sample` into name and counter spans in the builder.
LESSON: In the converter, protecting SVG styles with a `style` allow-list also kept the cover `h1` inline `font-size:72px`; mark SVG styles with a temporary attribute (`st=`) and restore it after stripping inline styles.
LESSON: Production `.mk` blocks are preformatted text; convert them to `<pre>` or the pipeline collapses into one line. Production SVG diagrams lose their fills without the old CSS: inline the styles with the pilot variables.
CONFLICT: Production Cierre card said OpenCode and Codex "load the skill, mode adapt"; replaced by `/test-framework-adaptation` (OpenCode) and `$test-framework-adaptation` (Codex) per standard 2.1.
CONFLICT: Production cover notes said "Pulsá → para avanzar, S para modo presentador, O para overview, F para pantalla completa" (controls of the old player that no longer exist); removed that sentence (EN equivalent too).
CONFLICT: Production note "El mapa del slide 3" became "El mapa de la skill" (EN "The skill map") because slide numbers no longer match.
STANDARD: The skill has ten workflow phases; I grouped them into four player phases to keep the pilot's four-wide map (0-2, 3-5, 6-7, 8-9).
DOUBT: The origin slide shows `/project-discovery` as a second source with a caption saying it never runs the skill; if Ely prefers only the person as a source, drop the second reveal.
DOUBT: Production Detalle text keeps voseo (copied as is per lesson 5); Ely may want it moved to tuteo.
