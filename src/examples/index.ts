export interface Example {
  id: string;
  name: string;
  source: string;
  /**
   * Big enough that perfboard annealing takes tens of seconds; the unit tests skip these on
   * perfboard and leave them to the baseline (`npm run baseline`).
   */
  large?: boolean;
}

export const EXAMPLES: Example[] = [
  {
    id: 'led',
    name: 'LED + resistor',
    source: `# The simplest circuit: an LED with a series resistor.
# Format: REF FOOTPRINT [VALUE] pin=NET ...
J1 header2 PWR 1=VCC 2=GND
R1 axial(4-6) 330R 1=VCC 2=A
D1 radial(1) LED 1=A 2=GND
`,
  },
  {
    id: '555',
    name: '555 LED flasher',
    source: `# NE555 astable LED flasher.
# 555 pins: 1 GND, 2 TRIG, 3 OUT, 4 RESET, 5 CTRL, 6 THR, 7 DIS, 8 VCC
J1 header2 PWR 1=VCC 2=GND
U1 dip8 NE555 1=GND 2=THR 3=OUT 4=VCC 5=CV 6=THR 7=DIS 8=VCC
R1 axial(4-8) 1k 1=VCC 2=DIS
R2 axial(4-8) 47k 1=DIS 2=THR
C1 radial(2) 10u 1=THR 2=GND
C2 radial(1) 10n 1=CV 2=GND
R3 axial(4-8) 470R 1=OUT 2=LED_A
D1 radial(1) LED 1=LED_A 2=GND
`,
  },
  {
    id: 'astable',
    name: 'Transistor astable',
    source: `# Two-transistor astable multivibrator (alternately flashing LEDs).
# BC547 (TO-92): pin 1 = C, 2 = B, 3 = E. LED pin 1 = anode.
J1 header2 PWR 1=VCC 2=GND
Q1 to92 BC547 1=C1 2=B1 3=GND
Q2 to92 BC547 1=C2 2=B2 3=GND
R1 axial(4-8) 470R 1=VCC 2=LED1
D1 radial(1) LED 1=LED1 2=C1
R4 axial(4-8) 470R 1=VCC 2=LED2
D2 radial(1) LED 1=LED2 2=C2
R2 axial(4-8) 47k 1=VCC 2=B2
R3 axial(4-8) 47k 1=VCC 2=B1
C1 radial(2) 10u 1=C1 2=B2
C2 radial(2) 10u 1=C2 2=B1
`,
  },
  {
    id: 'sallen-key',
    name: 'TL072 low-pass filter',
    source: `# Single-supply 2nd-order Sallen-Key low-pass filter with a buffered mid-rail.
# TL072 pins: 1 OUTA, 2 -INA, 3 +INA, 4 V-, 5 +INB, 6 -INB, 7 OUTB, 8 V+
J1 header2 PWR 1=VCC 2=GND
J2 header3 IO 1=IN 2=OUT_AC 3=GND
R1 axial(4-8) 100k 1=VCC 2=VREF
R2 axial(4-8) 100k 1=VREF 2=GND
C1 radial(2) 10u 1=VREF 2=GND
U1 dip8 TL072 1=VMID 2=VMID 3=VREF 4=GND 5=SK_B 6=OUT 7=OUT 8=VCC
C2 radial(2) 1u 1=IN 2=SK_IN
R5 axial(4-8) 100k 1=SK_IN 2=VMID
R3 axial(4-8) 10k 1=SK_IN 2=SK_A
R4 axial(4-8) 10k 1=SK_A 2=SK_B
C3 radial(1) 10n 1=SK_A 2=OUT
C4 radial(1) 4n7 1=SK_B 2=VMID
C5 radial(2) 1u 1=OUT 2=OUT_AC
C6 radial(1) 100n 1=VCC 2=GND
`,
  },
  {
    id: 'lm386',
    name: 'LM386 amplifier',
    source: `# LM386 audio amplifier, gain 200, with volume pot and Zobel network.
# LM386 pins: 1 GAIN, 2 -IN, 3 +IN, 4 GND, 5 VOUT, 6 VS, 7 BYPASS, 8 GAIN
J1 header2 PWR 1=VCC 2=GND
J2 header2 IN 1=IN 2=GND
J3 header2 SPK 1=SPK 2=GND
RV1 pot 10k 1=IN 2=WIPER 3=GND
U1 dip8 LM386 1=G1 2=GND 3=WIPER 4=GND 5=VOUT 6=VCC 7=BYP 8=G8
C1 radial(1) 10u 1=G1 2=G8
C2 radial(2) 10u 1=BYP 2=GND
C3 radial(1) 100n 1=VCC 2=GND
C4 radial(1) 47n 1=VOUT 2=ZOB
R1 axial(4-6) 10R 1=ZOB 2=GND
C5 radial(3) 220u 1=VOUT 2=SPK
C6 radial(2) 100u 1=VCC 2=GND
`,
  },
  {
    id: 'pedal',
    name: 'Guitar boost pedal (arXiv:2512.04910)',
    source: `# Single-transistor boost/overdrive with diode clipping, tone and volume.
# Rebuilt from Fig. 3a of arXiv:2512.04910 (Li), the paper's guitar-pedal benchmark:
# 18 parts and 12 nets, with the pots and the boost switch on the board as in the paper.
# The In, Out and +9V wires solder straight to R6/C2, Volume1's wiper and C1.
# 2N3904 (TO-92): pin 1 = E, 2 = B, 3 = C. Diodes: pin 1 = anode. Pots: pin 2 = wiper.
C1 radial(2) 47u 1=VCC 2=GND
R4 axial(4-8) 1M3 1=VCC 2=BASE
R5 axial(4-8) 510k 1=BASE 2=GND
R6 axial(4-8) 1M 1=IN 2=GND
C2 radial(3) 470u 1=IN 2=BASE
R2 axial(4-8) 10k 1=VCC 2=BOOST
R1 axial(4-8) 6k8 1=BOOST 2=COLL
Boost1 header2 SW_SPST 1=BOOST 2=COLL
Q1 to92 2N3904 1=EMIT 2=BASE 3=COLL
R3 axial(4-8) 2k 1=EMIT 2=GND
Gain1 pot 1k 1=EMIT 2=GAIN 3=GAIN
C4 radial(2) 47u 1=GAIN 2=GND
C3 radial(2) 1u 1=COLL 2=CLIP
D1 axial(3-6) 1N4148 1=CLIP 2=GND
D2 axial(3-6) 1N4148 1=GND 2=CLIP
Tone1 pot 10k 1=TONE_OUT 2=TONE 3=CLIP
C5 radial(1) 10n 1=TONE 2=GND
Volume1 pot 100k 1=TONE_OUT 2=OUT 3=GND
`,
  },
  {
    id: 'chaser',
    large: true,
    name: '555 + 4017 LED chaser',
    source: `# Ten-LED chaser: a 555 clocks a CD4017 decade counter, one LED per output.
# The LEDs share one cathode resistor (only one is lit at a time).
# CD4017: 1 Q5, 2 Q1, 3 Q0, 4 Q2, 5 Q6, 6 Q7, 7 Q3, 8 VSS, 9 Q8, 10 Q4, 11 Q9,
#         12 CO (unused), 13 CLK INH, 14 CLK, 15 RESET, 16 VDD.
J1 header2 PWR 1=VCC 2=GND
U1 dip8 NE555 1=GND 2=THR 3=CLK 4=VCC 5=CV 6=THR 7=DIS 8=VCC
R1 axial(4-8) 1k 1=VCC 2=DIS
R2 axial(4-8) 47k 1=DIS 2=THR
C1 radial(2) 10u 1=THR 2=GND
C2 radial(1) 10n 1=CV 2=GND
C3 radial(1) 100n 1=VCC 2=GND
U2 dip16 CD4017 1=Q5 2=Q1 3=Q0 4=Q2 5=Q6 6=Q7 7=Q3 8=GND 9=Q8 10=Q4 11=Q9 13=GND 14=CLK 15=GND 16=VCC
D1 radial(1) LED 1=Q0 2=LEDK
D2 radial(1) LED 1=Q1 2=LEDK
D3 radial(1) LED 1=Q2 2=LEDK
D4 radial(1) LED 1=Q3 2=LEDK
D5 radial(1) LED 1=Q4 2=LEDK
D6 radial(1) LED 1=Q5 2=LEDK
D7 radial(1) LED 1=Q6 2=LEDK
D8 radial(1) LED 1=Q7 2=LEDK
D9 radial(1) LED 1=Q8 2=LEDK
D10 radial(1) LED 1=Q9 2=LEDK
R3 axial(4-8) 470R 1=LEDK 2=GND
`,
  },
  {
    id: 'headphone-amp',
    large: true,
    name: 'Discrete headphone amplifier',
    source: `# Single-supply discrete amplifier: differential input pair, PNP voltage-amplifier stage,
# diode-biased complementary emitter followers, output capacitor and Zobel network.
# No ICs, so there is no large part to anchor the layout.
# TO-92 transistors: pin 1 = C, 2 = B, 3 = E. Diodes: pin 1 = anode.
J1 header2 PWR 1=VCC 2=GND
J2 header2 IN 1=IN 2=GND
J3 header2 OUT 1=SPK 2=GND
R1 axial(4-8) 22k 1=VCC 2=VB
R2 axial(4-8) 22k 1=VB 2=GND
C1 radial(2) 10u 1=VB 2=GND
C2 radial(2) 1u 1=IN 2=INB
R3 axial(4-8) 47k 1=VB 2=INB
Q1 to92 BC547 1=Q1C 2=INB 3=TAIL
Q2 to92 BC547 1=VCC 2=FB 3=TAIL
R4 axial(4-8) 4k7 1=TAIL 2=GND
R5 axial(4-8) 2k2 1=VCC 2=Q1C
Q3 to92 BC557 1=VAS 2=Q1C 3=VE3
R6 axial(4-8) 220R 1=VCC 2=VE3
C4 radial(1) 100p 1=VAS 2=Q1C
D1 axial(3-6) 1N4148 1=VAS 2=MID
D2 axial(3-6) 1N4148 1=MID 2=VAS_LO
R7 axial(4-8) 2k2 1=VAS_LO 2=GND
Q4 to92 BC337 1=VCC 2=VAS 3=E4
Q5 to92 BC327 1=GND 2=VAS_LO 3=E5
R8 axial(4-8) 2R2 1=E4 2=OUTN
R9 axial(4-8) 2R2 1=E5 2=OUTN
R10 axial(4-8) 22k 1=OUTN 2=FB
R11 axial(4-8) 1k 1=FB 2=FBG
C3 radial(2) 22u 1=FBG 2=GND
C5 radial(3) 220u 1=OUTN 2=SPK
R12 axial(4-8) 10R 1=OUTN 2=ZOB
C6 radial(1) 100n 1=ZOB 2=GND
C7 radial(3) 220u 1=VCC 2=GND
C8 radial(1) 100n 1=VCC 2=GND
`,
  },
  {
    id: 'vu-meter',
    large: true,
    name: '8-LED VU meter',
    source: `# Eight-LED audio level meter. A TL072 precision rectifier and peak detector feed SIG
# to eight LM339 comparators; a resistor ladder sets their thresholds T1..T8 above the
# mid-rail VREF. Each comparator sinks one LED's current when SIG passes its threshold.
# TL072: 1 OUTA, 2 -INA, 3 +INA, 4 V-, 5 +INB, 6 -INB, 7 OUTB, 8 V+.
# LM339: 1 OUT2, 2 OUT1, 3 VCC, 4 IN1-, 5 IN1+, 6 IN2-, 7 IN2+, 8 IN3-, 9 IN3+,
#        10 IN4-, 11 IN4+, 12 GND, 13 OUT4, 14 OUT3. Diodes and LEDs: pin 1 = anode.
J1 header2 PWR 1=VCC 2=GND
J2 header2 IN 1=AUD 2=GND
R5 axial(4-8) 10k 1=VCC 2=VREF
R6 axial(4-8) 10k 1=VREF 2=GND
C3 radial(2) 10u 1=VREF 2=GND
C1 radial(2) 1u 1=AUD 2=AIN
R1 axial(4-8) 10k 1=AIN 2=INV
U1 dip8 TL072 1=OUTA 2=INV 3=VREF 4=GND 5=ENV 6=SIG 7=SIG 8=VCC
D1 axial(3-6) 1N4148 1=INV 2=OUTA
D2 axial(3-6) 1N4148 1=OUTA 2=REC
R2 axial(4-8) 10k 1=REC 2=INV
R3 axial(4-8) 1k 1=REC 2=ENV
C2 radial(2) 4u7 1=ENV 2=VREF
R4 axial(4-8) 470k 1=ENV 2=VREF
R7 axial(4-8) 4k7 1=VCC 2=T8
R8 axial(4-8) 470R 1=T8 2=T7
R9 axial(4-8) 470R 1=T7 2=T6
R10 axial(4-8) 470R 1=T6 2=T5
R11 axial(4-8) 470R 1=T5 2=T4
R12 axial(4-8) 470R 1=T4 2=T3
R13 axial(4-8) 470R 1=T3 2=T2
R14 axial(4-8) 470R 1=T2 2=T1
R15 axial(4-8) 470R 1=T1 2=VREF
U2 dip14 LM339 1=O2 2=O1 3=VCC 4=SIG 5=T1 6=SIG 7=T2 8=SIG 9=T3 10=SIG 11=T4 12=GND 13=O4 14=O3
U3 dip14 LM339 1=O6 2=O5 3=VCC 4=SIG 5=T5 6=SIG 7=T6 8=SIG 9=T7 10=SIG 11=T8 12=GND 13=O8 14=O7
C4 radial(1) 100n 1=VCC 2=GND
C5 radial(1) 100n 1=VCC 2=GND
C6 radial(2) 100u 1=VCC 2=GND
D3 radial(1) LED 1=A1 2=O1
D4 radial(1) LED 1=A2 2=O2
D5 radial(1) LED 1=A3 2=O3
D6 radial(1) LED 1=A4 2=O4
D7 radial(1) LED 1=A5 2=O5
D8 radial(1) LED 1=A6 2=O6
D9 radial(1) LED 1=A7 2=O7
D10 radial(1) LED 1=A8 2=O8
R16 axial(4-8) 1k 1=VCC 2=A1
R17 axial(4-8) 1k 1=VCC 2=A2
R18 axial(4-8) 1k 1=VCC 2=A3
R19 axial(4-8) 1k 1=VCC 2=A4
R20 axial(4-8) 1k 1=VCC 2=A5
R21 axial(4-8) 1k 1=VCC 2=A6
R22 axial(4-8) 1k 1=VCC 2=A7
R23 axial(4-8) 1k 1=VCC 2=A8
`,
  },
];
