// ONS UK Single year life tables, 2025 worksheet (released 10 Dec 2026).
// Columns C/J, qx per million at attained ages 0–100. Crown copyright, OGL v3.0.
// These are period rates, without future mortality improvements or underwriting.
export const lifeTableSource = "https://www.ons.gov.uk/peoplepopulationandcommunity/birthsdeathsandmarriages/lifeexpectancies/datasets/singleyearlifetablesukandconstituentcountries";
const perMillion = {"Male": [4483, 221, 148, 103, 97, 81, 105, 61, 79, 60, 51, 80, 102, 120, 122, 180, 197, 288, 442, 447, 549, 441, 486, 488, 506, 511, 602, 550, 643, 682, 768, 804, 787, 904, 914, 1053, 1169, 1181, 1285, 1402, 1403, 1655, 1979, 1996, 2167, 2319, 2563, 2817, 2900, 3330, 3537, 3970, 4364, 4616, 4892, 5342, 5844, 5911, 6503, 7165, 7712, 8246, 8737, 9652, 10376, 11316, 12247, 14072, 14989, 17068, 18317, 19686, 21721, 24171, 26784, 29434, 32906, 35481, 38699, 44915, 50357, 55838, 61903, 69733, 81378, 90928, 101190, 111858, 128790, 144569, 156507, 174292, 198217, 216725, 235991, 270344, 282022, 314165, 330705, 343332, 376451], "Female": [3690, 202, 124, 73, 88, 83, 65, 59, 62, 46, 61, 56, 74, 75, 104, 100, 136, 164, 189, 198, 236, 237, 192, 194, 227, 238, 226, 271, 247, 312, 321, 346, 402, 514, 514, 535, 628, 706, 711, 821, 861, 954, 1100, 1147, 1347, 1378, 1499, 1544, 1786, 1970, 2163, 2309, 2519, 2762, 2976, 3072, 3329, 3825, 4093, 4520, 4899, 4871, 5786, 6651, 7057, 7623, 8307, 9372, 10151, 11017, 12481, 13455, 14824, 15741, 17896, 20148, 22075, 24738, 26680, 31993, 36579, 40524, 45450, 52413, 61591, 67518, 76641, 86908, 98495, 110860, 127641, 143041, 162517, 181004, 200362, 220320, 243459, 263575, 287620, 310752, 332672]};

export function ukDeathProbability(table:keyof typeof perMillion, age:number) {
  const rate=perMillion[table][age];
  if (rate==null) throw new Error("The ONS life tables cover ages 0 to 100.");
  return rate / 1_000_000;
}

// Invert the first-event CDF once. Drawing the same quantile for each quote
// gives every option identical household shocks, including no event at all.
export function incidentDistribution(annualProbabilities: number[]) {
  let survival=1;
  return annualProbabilities.map(rate=>{
    if (!(rate>=0 && rate<=1)) throw new Error("Enter an annual probability from 0 to 100%.");
    survival *= (1-rate)**(1/12);
    return 1-survival;
  });
}

export function recoveryMonths(quantile:number, monthlyChance:number, maximum:number) {
  if (!monthlyChance || !maximum) return maximum;
  if (monthlyChance===1) return 1;
  return Math.min(maximum,1+Math.floor(Math.log1p(-quantile)/Math.log1p(-monthlyChance)));
}
