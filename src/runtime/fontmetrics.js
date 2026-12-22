// ERZEUGT von tools/fontmetrics.py – nicht von Hand ändern.
// Windows-Zeilenmaße der Kernschriften: usWinAscent/usWinDescent (in
// 1/unitsPerEm) und die VDMX-Tabellen (Pixelwerte je Schriftgröße und
// Schnitt). v: [Startgröße, Ascent, Descent, Folge]; ein Zeichen der Folge
// = Zunahme zur nächsten Größe: Base64-Ziffer = (dAscent + 2) * 8 + (dDescent + 2).
// s: Tabelle je Schnitt [normal, fett, kursiv, fett-kursiv].
export const CORE_FONT_DATA = {
  'arial': { upm: 2048, wa: 1854, wd: 434, s: [0, 1, 2, 3], v: [
    [8, 8, 2, 'baaaaSaaTiaaTaaThjaSabSaiaTaaTaaiSbaSiaiTaabSaibSaSaaabaaaTaabaaaSaajSaabSabiSabaRbiaSbaaTiaabSabhSabaSbaiSbaaTaiaSaabSiabaSbaaabaZTaaiTaabSaiZTabaaSiaaTaaabbaaSaaiSaaaTaajbSaaaSibaSaaaababSabaaaaaaSaibTaabSiaaSaabSjaaSaaajSabaSajaSaaaSjaaTaaaSjaa'],
    [8, 8, 2, 'aabaaSbaSiabSiabaSbaaaaaabTiaaSaabbSiaaaSjaaTaaaaTiaaTaibaSaaaSjbaaSaiaaUZaaSiabaSajaSabaaSiabSbaiaSaabaabaaSabiaSabaSjaaaSabiTaaaaSibaaSbaiTaZaaSiacSaaiZSbaaTjZaaTaaiaSbabSiaaaTaajSaaaaTiaaSbaajSaaaababaSaaiaTaabSiaabSaaiSbabaaaaaaTabiSaaabaaaaTa'],
    [8, 8, 3, 'aaaaaSaiTbaaSbiSaaaSjaaTaaaabaaSbaiSbaaaaaacSaaaSabaSaarSbZaSbaaTaaiaSaabSbaabaaaSaiaSciaSbaaaSaaiSaabSbaaSiaiSbaaSababaaaaSbaaSibaSabaSibiSaaTSiaaaSbiaTaabSaiaSabaSaiaScaiaSabaSaaaabaaSbbaaaaaaabaaSabaSbiaSabaSiabSaiaSabbaSabiSaaaSaibSabbaaaaSaaa'],
    [8, 8, 2, 'aSibaSaaTibaSaabZbiSbSaaiTaaaTaiaTaaaaiaTabSaaibSaaaSjabaSaaiTaaabSiaaTaaaabaabSaaiaSbabSiaaaTaajRbabaSaiaSbaabaaaaTaaiaSbabSiaajSaabaaaaaTaiaRbabaaaaaSbZjaSaacRiaabSaajSaaabSiabSaaaiTaaaTaibaSaaaabaabSiaaTaaaiTaabSaiaaSbabaaaaaTaiaSbabaaaaaSabibS'],
  ] },
  'times new roman': { upm: 2048, wa: 1825, wd: 443, s: [0, 1, 2, 3], v: [
    [8, 8, 2, 'iSbaSaTiSaTaaiTaiSbiSaaTaiaTaaSjaaabaaSbaaSjaSabaiSaTaaiTaaaTiaSbaaabaaSbiSabaSiabSaabaaaTaiaTaaSjaaSbaaabaSaajSaabSiaTaaabaaaTaiSbaaSjaaSabaaYbSaibSaaTiaaTaaiTaaZSjaSabaaabaSajSaabSiabSaiTaiaSbaaabaSabiSabaSibSaabaaabSaiSbaaSjaaSaaaabaSajaSabSiab'],
    [8, 9, 2, 'aSabSiSbSabaaaSaqTaaSjaSaabaaaTaiaabaaSbaaabaaSaibSaaSjaSabaaabSiaaSbajRbaSiabSaaiTaaSjaaSajaSaaTiaaTaibRbaSjZbSaibSaaabaaSajaSabaaabSaibSbZabaaSjZbSaabaaaSjaaSabiSbaSjZbSaiaTaaSjaaSaibSaaTiaaSbiaSbaabZbSaiaTaaabaaSajaSaabaaaTaiaSbaabZbSiabSaaabaa'],
    [8, 7, 2, 'aibaSaTiSaTaaiTaiSbiaaaTaiaTaaSjaSabaaSbSiabaSabaaaaTaaiTaaaTiaSbaaabaaSbiSabaSiabSaabaaaTaiaTaaSjaaSbaaabaSaajSaabSiaTaaabaaaTaiSbaaSjaaSabaaYbSaibSaaTiaaTaaiTaaZSjaSabaaaaaSaiSbabRjZbSaabbaaSbiaSbaSibaSZbaaabSaajSaabSiaSbaabbaaSaiSZbaSibaTZbaaab'],
    [8, 8, 3, 'ZSjaTaaaTaTahaTiiSaaaabSiabSiaSbaSibaSSbSqaSjSaabSaaSibaSaibSaabaaaSbaiSajSabaSbaZbaaSbiaSabiSaaTaaabaibSaaSabaaaabSaiSbaiSabaSabaaiaTaaaTaaaabaSaibSiaTaaaSbaiSbiaSbaSaibSaaaTaiSibaSaabSaiTaiaTaaaSibSaabSaiabaaSbaaSbiaSaiTaaaTiaaSbaSaijSbaaSaaSbia'],
  ] },
  'courier new': { upm: 2048, wa: 1705, wd: 615, s: [0, 1, 2, 3], v: [
    [8, 6, 2, 'rSiaTaSabSaaTaabiSaTaaSjSabSSabSiTaaSbaSabqaTaaSbSaiTaaTaaSbaaaTaaTaSibSaaTaSriSabSaSbaabaSabSaSjaSbaSaTaiTaaSbiaabaaTaaSbSiaTaaTaSabaaaTaSbaSibSqSbaSbiSabSaSbaabaSaTaaSjaSbSaaTaijaaSbSaabaaTaSabSiaTaSbaSajSaSbaSbqaabSaSbaSbiSaTaaSbaabSaaTaqSbSabS'],
    [8, 8, 3, 'aaabSSTaiaTaSbiSbaaSbaSbaSjaSijSabSabSaaTaabaSbaSajSabiabSaaTaabaaTaaSbaSbSijSaqTaaTaabaaSbaSbaSjaSabSabiabaaSbaSbaSjaSabSabSajSaqTaaTaabaSabSabSajSaaTaaTqabaaSbaSbaSjaSaTaaTaabaaibaSbaSjaSabSabSajSaaTaSbqSjaSabSabSajSaibaaTaabaaabaSbSajSaaTaiTaab'],
    [8, 6, 2, 'rSjaaSTaaSabaaSbiSaTiaSaTaaSbrSabaaSiTaaSbSaiTaaSbSaiSsaSabSiSbaSaaTiaSbSaaTiaSsaSaSbiSabSaSbiSaaTaaSjSKbTaaSybSaSbaSibSaaTaSiaTabSbaaaTaaSabaqSbaSabaaaTSTaaTaaSjaSaTaaSibSaaTaiajTaaSbaSabaaSbaSajSaSabSaacaSabiaaSjaSaTaaSjaSabSaSbjSaaTaaSbaaaSraSa'],
    [8, 8, 3, 'aaabSaTaaSbaSbiabSaSbaSjaSbaSqbSajSabSaaTaabaSbaSabaabSqbSaabaaTaaTaaabaSbSabSiajaaTaaTiaSbaSbaSbiSabSabSqbaaSbaSbaabaSabSabaabSaajaabaaTaSabSibSabSaaTiaTaajaaSbiSbaSbaSabaaTaaTaaabqSbaSbaaabSabSabaaaTaSbaSzaSabSabSibSaaTaaTaiTaaSbqSbaabSaaTaSTaab'],
  ] },
  'comic sans ms': { upm: 2048, wa: 2257, wd: 597, s: [0, 1, 0, 1], v: [
    [8, 8, 2, 'jaabaaajaSbiaaTiabiaabiaTaibaaabaiTaaqbSibaaabaibSaibaSjaajSaajaSbiaibaabiSajaaTiabaaabiaTaiSbiSbaqaTaibaabaaiTaibSaibaSjaaiTaajaabiaabaabiSajaSbiaaTiabiSbaiaTqabaaabaabaiaTaibaabaaiTaajaSibiabaaabaajaSbiaabaabiSabiaTiaaTqabiSbaiaTaibaaabaiTaaibSi'],
    [8, 9, 2, 'baiSjSibbSiiTaajSaiaaTqaSjaaTiiSjSiSjaabaaiTiSjabZbiSbajZTjaaabhTbaiabaabaaibaSjiSbaiSbqSbSqSbiabSiiTaajSibaaabiabSiabaajSaajaSjaabaiSjSibaaajSajaaSjiSbiaTaqSbaiTaiabSijSiSjSibaiTaaibSibaaajSabiaSjaabaiTiSijSabiSajaaTqSabiaTiiTaaiTaibaaabaiTiSibai'],
  ] },
  'verdana': { upm: 2048, wa: 2059, wd: 430, s: [0, 0, 0, 0], v: [
    [8, 8, 2, 'iSaabaaSibaiSabaiaSbaaiSbaaiaTaaaiTaaaibSaaajSaaajaaSabiSaabiaSabaiaSbaiaTaaaibSaaicSaaajSaaajaSaabiSaabiSaabaiSabaiSabaiaSbaaiSbaaiaTaaaiTaaaibSiSajSiSajaSiSbiSiSbiaaSbaiaaTaiaaTaaiabSaiaTaaaibaSaibSaaajSiSajaaSabiSiSbiaaSbaiSabaiaaTaaiaTaaibaaSa'],
  ] },
  'georgia': { upm: 2048, wa: 1878, wd: 449, s: [0, 0, 0, 0], v: [
    [8, 7, 2, 'jaaaaaaSbaiTabSiaSaaiTaiSabSiSbaaaabSiabSbaaaaabaSaiSbaSjaaSajSabaaaaabSabiSaaaaaTiabaaSaababaaaaSbbaaaaSaiTaaaabaaabaSiSbaabaabaaSaabaaaaaaSkaRiSbaaaTiaaSjSabaaaaTiaSbaaaabaaSaibSaaabaaaaTiSiTaaaabSaiTaaiSbaaabSiaTaaabaaSibSaaaabaaaSbaiSbaaaabSiS'],
  ] },
  'trebuchet ms': { upm: 2048, wa: 1923, wd: 455, s: [0, 0, 0, 0], v: [
    [8, 10, 3, 'bSabZSibTZabaSaajaiaTaaabTZabjRaTibaiSbiaaTbZaaUaRqcShbibSaSbqSaSbjRaTbpicSaRjbSaSjiSaSbibhTbiZaUaaZcSahTjaaabiTaSibaZTbaSiTiiZkSabSaabhTabaSibSrRjaSiTaaUZaajSiabjRaTiiSbSjSaaTbhiacZaacSZSjjRbSjiSaSjqSaTbRibTaRrbaZTbqSaSbqSaTabZaUihacaaRciSaSjiSaT'],
  ] },
  'impact': { upm: 2048, wa: 2066, wd: 432, s: [0, 0, 0, 0], v: [
    [8, 9, 2, 'iaaTaaaaTaaiaTaaqaTaaabSiaaTaaaajaaaiTiaabSaaaTaqaKraKarSaaabSaayLiaKajaaabSaiabiaaKrSaaaTiaSbSaqibaaaSbaaSabaaazSaaaTaaaSjaSaibiaabSaiaTaaSajaSaqbaaabSaaSjaaSibqSaabSaabaiaSbaaiabaSajaaaaTaaaSraaaajSaibSaaaTaqaSjaSaibSaajSaaibaaSabiaaabSaajaaaSbi'],
  ] },
  'arial black': { upm: 2048, wa: 2254, wd: 634, s: [null, null, null, null], v: [
  ] },
};
