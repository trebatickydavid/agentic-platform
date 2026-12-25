# Ako používať Agentic Platform

[English](../USAGE.md) · **Slovenčina**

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
5. **Enter** pošle správu, **⌘↵** pošle hneď aj počas práce agenta.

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

## Klávesy

V meste: **G** Mozog, **P** panel, **W** Pracovňa, **⌘K** hľadať, **U** nahlásiť chybu, **Esc** späť, **?** riadok skratiek, **⌘,** Nastavenia.
