import { ScoringRulesConfig } from '../types/game';

export class ScoringManager {
  public rules: ScoringRulesConfig;
  public score = 0;
  public aiScore = 0;
  public round = 1;
  public difficultyLevel = 1;
  public menimpangSuccessCount = 0;
  public menimpangCombo = 0;

  constructor(initialRules?: Partial<ScoringRulesConfig>) {
    this.rules = {
      targetHitPoints: 20,
      wrongCapPenalty: 5,
      menimpangBasePoints: 50,
      menimpangComboBonus: 20,
      menimbangPointsPerCap: 10,
      missRule: 'switch_turn',
      maxRetriesPerTurn: 1,
      ...initialRules,
    };
  }

  public resetMatch(): void {
    this.score = 0;
    this.aiScore = 0;
    this.round = 1;
    this.difficultyLevel = 1;
    this.menimpangSuccessCount = 0;
    this.menimpangCombo = 0;
  }

  public updateRules(partial: Partial<ScoringRulesConfig>): void {
    this.rules = { ...this.rules, ...partial };
  }

  public awardTargetHit(isPlayer: boolean): number {
    const pts = this.rules.targetHitPoints;
    if (isPlayer) this.score += pts;
    else this.aiScore += pts;
    return pts;
  }

  public applyWrongCapPenalty(isPlayer: boolean): number {
    const pen = this.rules.wrongCapPenalty;
    if (isPlayer) this.score = Math.max(0, this.score - pen);
    else this.aiScore = Math.max(0, this.aiScore - pen);
    return pen;
  }

  public awardMenimpang(isPlayer: boolean): { totalAwarded: number; comboBonus: number } {
    if (isPlayer) {
      this.menimpangSuccessCount++;
      const comboBonus = this.menimpangCombo * this.rules.menimpangComboBonus;
      const totalAwarded = this.rules.menimpangBasePoints + comboBonus;
      this.score += totalAwarded;
      this.menimpangCombo++;
      return { totalAwarded, comboBonus };
    } else {
      const totalAwarded = this.rules.menimpangBasePoints;
      this.aiScore += totalAwarded;
      return { totalAwarded, comboBonus: 0 };
    }
  }

  public failMenimpang(isPlayer: boolean): void {
    if (isPlayer) {
      this.menimpangCombo = 0;
    }
  }

  public awardMenimbangCap(isPlayer: boolean): number {
    const pts = this.rules.menimbangPointsPerCap;
    if (isPlayer) this.score += pts;
    else this.aiScore += pts;
    return pts;
  }

  public awardMenimbang(isPlayer: boolean, caughtCount: number): number {
    const pts = Math.max(0, caughtCount) * this.rules.menimbangPointsPerCap;
    if (isPlayer) this.score += pts;
    else this.aiScore += pts;
    return pts;
  }
}

