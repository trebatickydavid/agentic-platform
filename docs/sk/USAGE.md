# Ako používať Agentic Platform

[English](../USAGE.md) · **Slovenčina**

## Ako to funguje za minútu

| V meste vidíš | V skutočnosti je to |
|---|---|
| **Mesto** | tvoj disk, priečinky s projektmi |
| **Budova** | skupina projektov (napr. Práca, Škola, Vlastné) |
| **Poschodie** | jeden priečinok projektu |
| **Vedúci poschodia** | Claude Code spustený presne v tom priečinku, vidí a mení iba ten projekt |
| **Tím** | špecialisti (`.claude/agents/*.md`), ktorým vedúci sám posiela úlohy |
| **Karta** | rozhoduješ ty: v režime Pýtať sa agent bez tvojho kliknutia nič nezmení |

**Jedno pravidlo:** úlohu napíš na poschodie projektu, ktorého sa týka. Keď nevieš ktoré, napíš ju do „Čo treba spraviť?“ v prehľade mesta.

Mesto samo nič nerobí. Pracuje, až keď niektorému vedúcemu napíšeš úlohu, presne ako keď v tom priečinku spustíš Claude Code.

## Prvých 10 minút

1. **Klikni na poschodie projektu, ktorý poznáš.** Otvorí sa kancelária s vedúcim.
2. **Prvá úloha, iba čítanie:** „Pozri sa na tento projekt a povedz mi v 5 bodoch, čo v ňom je a čo je rozrobené.“ Agent číta bez pýtania a odpovie o tvojom projekte.
3. **Druhá úloha so zmenou:** niečo malé, napr. „Doplň do README, ako sa projekt spúšťa.“ Príde karta s presným zápisom. Prečítaj si ju a klikni Povoliť alebo Zamietnuť.
4. **Tím:** napíš „Navrhni tím.“ Príde karta s kandidátmi, prijmi jedného.
5. **Keď nevieš kam:** v prehľade mesta napíš úlohu do „Čo treba spraviť?“ a pozri, kam ju Mesto pošle.

To isté má appka ako lekcie: pri prvom spustení ponúkne rýchlu prehliadku, podrobnú alebo lekciu naživo v cvičnom priečinku. Neskôr ich nájdeš v **Nastavenia › Učenie**.

Na začiatok nechaj režim **Pýtať sa**, uvidíš každý krok agenta. Keď mu dôveruješ, prepni na **Úpravy bez pýtania**.

## Chcem…

| Chcem | Kde a čo napísať |
|---|---|
| opraviť chybu alebo doplniť funkciu | na poschodí projektu: čo nefunguje, ako to zopakovať, čo čakáš |
| najprv vidieť, čo agent spraví | režim **Najprv plán**, potom „uprav to podľa plánu“ |
| menej klikania | režim **Úpravy bez pýtania** alebo **Auto** (poistky platia stále) |
| viac vecí naraz v rôznych projektoch | **Dispečing** v prehľade mesta: napíš všetky úlohy naraz |
| pokračovať v staršej práci | kláves **W** (Pracovňa), vľavo zoznam konverzácií |
| aby si agent niečo pamätal | povedz mu to; navrhne pravidlo alebo poznámku s kartou |
| zmeniť samotné mesto (budovy, farby) | **Riadiaca centrála**: „zmeň nastavenie mesta“ |
| šetriť limit | nižší model alebo effort, radšej nová konverzácia ako veľmi dlhá |

Nižšie je podrobný popis všetkých častí.

## Mesto

- **Otáčanie a priblíženie:** ťahaj myšou, kolieskom približuj. Prejdenie nad poschodím ukáže jeho názov a posledné konverzácie.
- **Budovy** sú tvoje skupiny projektov, **poschodia** jednotlivé projekty. Poschodie, kde agent práve pracuje, jemne pulzuje. Keď agent čaká na tvoje schválenie, poschodie má výrazný pás a v hornej lište svieti „čaká na teba“.
- **Mozog** (ak ho máš) je budova v strede, kláves **G**.
- **Archív:** projekty bez aktivity sú v nízkej prístavbe vedľa budovy. Keď v nich začneš pracovať, vrátia sa do veže.

## Kancelária a chat

1. **Klik na poschodie** otvorí kanceláriu: vedúci v strede, okolo neho zamestnanci.
2. Napíš vedúcemu, čo treba. Agent pracuje priamo v priečinku projektu ako Claude Code.
3. **Schvaľovanie:** v režime Pýtať sa agent pred každým zápisom a príkazom ukáže kartu s presným krokom. Povoliť / Zamietnuť. Ak chceš menej klikania, prepni režim pri poli na písanie:
   - **Pýtať sa** (predvolený): karta pred každou zmenou a príkazom, okrem čítacích a toho, čo povoľujú tvoje nastavenia Claude Code,
   - **Úpravy bez pýtania**: zmeny súborov a jednoduché príkazy so súbormi (`mkdir`, `touch`) bez pýtania, ostatné príkazy sa pýtajú,
   - **Najprv plán**: agent najprv navrhne plán a nič nemení,
   - **Auto**: agent pracuje sám a pýta sa iba pri rizikových krokoch, poistky platia stále.
4. **Model a effort** zmeníš tiež pri poli na písanie. Vyšší effort = dôkladnejšie, ale viac míňa z limitu.
5. **Enter** pošle správu, **⌘↵** pošle hneď aj počas práce agenta. **@** pridá súbor z projektu.
6. **Zmeny** v hlavičke konverzácie ukážu necommitnuté zmeny projektu súbor po súbore, alebo iba zmeny tejto konverzácie (projekt musí byť v gite). **Vrátiť sem** pod tvojou správou vráti súbory aj konverzáciu do stavu pred ňou (súbory zmenené príkazom v termináli sa nevrátia).
7. **▶ Spustiť** pri príkaze v odpovedi ho spustí v priečinku projektu a výstup ukáže pod ním. Spúšťa sa iba tvojím klikom.

![Kancelária poschodia Databases: vľavo tím, vpravo agent Notes s kartou „Write file“ a tlačidlami Approve, Always a Reject (rozhranie po anglicky)](../images/floor-approval.png)

## Tím

- Povedz vedúcemu **„navrhni mi tím“**. Prejde projekt a kartou navrhne zamestnancov (meno, rola, čo robí). Klikneš Prijať, Upraviť alebo Nie.
- Zamestnanci sú obyčajné súbory `.claude/agents/<meno>.md` v projekte, fungujú aj v samotnom Claude Code.
- Vedúci im posiela úlohy sám (delegovanie), model a effort potvrdíš kartou. So zamestnancom môžeš písať aj priamo (klik na neho v kancelárii).

## Pamäť a poznámky

- Keď padne rozhodnutie, agent navrhne zápis kartou: **pravidlo** do `CLAUDE.md` projektu (ako v projekte pracovať) alebo **poznámku** do Mozgu či do priečinka projektu. Navrhnutá poznámka sa zapíše až po tvojom kliknutí. Nočný Kronikár, ktorý upratuje poznámky sám, je vypnutý, kým ho nezapneš v Mozgu (kláves **G**).

## Keď nevieš, kam s úlohou

- **„Čo treba spraviť?“** v prehľade mesta: napíš úlohu, Mesto navrhne poschodie a agenta.
- **Dispečing:** napíš viac úloh naraz, Mesto ich rozdelí a ku každej navrhne tím. Spustíš ich naraz alebo si ich pripravíš na neskôr.

## Pracovňa (W)

Všetky konverzácie mesta na jednej obrazovke bez 3D: vľavo zoznam (čo čaká na teba, čo beží, nedávne), v strede chat. Hodí sa na dlhšiu prácu.

![Pracovňa: vľavo konverzácie, ktoré čakajú na teba a bežia, v strede otvorená konverzácia s kartou na schválenie, vpravo malá mapa mesta (rozhranie po anglicky)](../images/workroom.png)

## Riadiaca centrála

Poschodie samotnej appky. Povedz jej agentovi, čo chceš v Meste zmeniť (napr. „pridaj budovu pre klientov“, „zmeň farbu Projektov“, „chcem tmavšie pozadie“). Zmeny vidíš v lište centrály, commit a push spustíš kliknutím. Keď sa mení server, agent ho po tvojom schválení reštartuje.

## Nastavenia (⌘,)

Vzhľad (Vrstvy alebo Pôvodné mesto, väčšie písmo, jazyk), upozornenia (zvuk, tichý režim, ticho do), spotreba a úroveň šetrenia, správa poschodí (premenovať, skryť, presunúť), naplánované úlohy. Zmenu budov a poznámok urobíš vetou „zmeň nastavenie Mesta“ v Riadiacej centrále alebo v priečinku appky.

## Šetrenie limitu predplatného

- Bežnú prácu rob s effortom `medium`, ťažké veci `high`.
- Malé úlohy daj lacnejšiemu modelu (Sonnet, Haiku).
- Dlhú konverzáciu radšej ukonči a začni novú. Odhad spotreby vidíš pri každej správe, limity v hornej lište.

## Zálohy

Server si odkladá kópiu svojho stavu (konverzácie, správy, povolenia, plány) do `data/backups`, jednu za každý z posledných 7 dní. Obrázky, prílohy a kľúče v nej nie sú. Poškodený súbor sám nahradí poslednou dobrou kópiou.

Keď sa chceš vrátiť k niektorému dňu, vypni server a v priečinku appky spusti:

```bash
npm run restore                  # vypíše zálohy
npm run restore -- 2026-01-31    # vráti stav z toho dňa
```

Stav pred obnovou ostane v `data/backups/before-restore-…`, rovnako sa vieš vrátiť aj k nemu.

## Klávesy

V meste: **G** Mozog, **P** panel, **W** Pracovňa, **⌘K** hľadať, **U** nahlásiť chybu, **Esc** späť, **?** riadok skratiek, **⌘,** Nastavenia.
