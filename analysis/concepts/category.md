# Category

Analysis: 4.2, 4.4, 4.6 · Data: `category`, `category_mapping` · Screens: [transacties](../screens/transacties.md), [overzicht](../screens/overzicht.md), [categorieen](../screens/categorieen.md), [importeren](../screens/importeren.md) · Phases: [0.1-1](../../plan/v0.1-mockup/01-foundation-and-start.md), [0.1-2](../../plan/v0.1-mockup/02-transacties-and-overzicht.md), [0.1-7](../../plan/v0.1-mockup/07-missing-designs.md), [0.4-1](../../plan/v0.4-categorisation/01-category-tree.md), [0.4-3](../../plan/v0.4-categorisation/03-categorise-in-transacties.md), [0.4-4](../../plan/v0.4-categorisation/04-categories-and-rules-screen.md), [0.5-1](../../plan/v0.5-bilance-import/01-spike-bilance-csv.md), [0.5-3](../../plan/v0.5-bilance-import/03-category-mapping.md), [0.5-6](../../plan/v0.5-bilance-import/06-learning-and-backfill.md), [0.7-1](../../plan/v0.7-overview/01-reports-api.md), [0.7-3](../../plan/v0.7-overview/03-overzicht-screen.md), [0.7-5](../../plan/v0.7-overview/05-start-spending.md), [0.9.2-5](../../plan/v0.9.2-improvements/05-category-field-drawer.md), [0.9.2-6](../../plan/v0.9.2-improvements/06-category-archive.md), [0.9.2-7](../../plan/v0.9.2-improvements/07-merge-move-delete.md), [0.9.2-9](../../plan/v0.9.2-improvements/09-category-notice.md), [0.9.2-12](../../plan/v0.9.2-improvements/12-category-detail-rules.md)

## Rules
- One **category tree shared by all users** (names, types, colours and icons only, no amounts). Starts from a Dutch default set (the design's tree), editable in Categorieën en regels: add, rename, move, copy, merge, archive, order, recolour, delete. Everyone signed in may edit, for everyone.
- **Two levels**: a top category and its subcategories. A subcategory takes its parent's type and colour. A top with live subcategories cannot become a subcategory (move its subcategories first); it can be merged into another top or deleted together with them (0.9.2-7).
- **Icon** (CAT-6): every category and subcategory has one icon from a fixed list of 49 names, chosen in the category editor; none chosen means the generic tag icon. The icon is per category, never inherited. The colour is never chosen per subcategory: it stays that of its main category.
- **Names**: 1 to 60 characters, unique per parent (case-insensitive). Commas, ampersands and other punctuation are plain data (`Energie, nutsvoorzieningen`, `Eten & Drinken`) and are never split.
- **Delete** (0.9.2-7) says where its transactions go: to a live category of the same type, or back to uncategorised (the dialog's default is "Niet gecategoriseerd"; a category a split part uses cannot go there). A top is deleted with its subcategories and one target for the whole branch. Transactions, split parts, import mappings and recurring items move to the target; the branch's **rules, budget and suggestions are deleted**, of every user.
- **Merge** (0.9.2-7) folds a category into another of the same type for everyone: transactions, split parts, rules, recurring items, import mappings and suggestions move, and the budgets add up when both have an amount, else the merged category runs on its average ([budget](budget.md)). A top with live subcategories merges only into another top (a subcategory of the same name is merged into the one the target has, the others move under the target). A move, a promote, a restore or a copy that meets a name offers the same two ways out, "Samenvoegen" or "Andere naam" (a copy only the new name); the server's refusal stays the plain `400` "Er is al een categorie … op die plaats.".
- **Move and copy** (0.9.2-11): move under another top (adopting its type and colour, adding its budget to that top's), make a subcategory a top, demote a top without live subcategories; copy makes a new subcategory with the same name and emoji and no budget. Undo (the toast) exists for move, promote, rename and archive, not for copy, merge or delete. Reports follow the **current** tree: a moved or merged category takes its past months with it.
- **Archive** (0.9.2-6, migration 0023, `archived`): hides a category from every picker without deleting anything. Archiving a top archives its live subcategories with it, restoring the top restores exactly those; a live category never has an archived parent. The category stays in the tree and in the filters of Transacties and Overzicht (history points at it), its **rules pause** (they still show, "gepauzeerd"), its **budget stops** (the plan uses the average), its suggestions and saved import mappings are skipped, its recurring items keep their category, and no write can name it. The name is free again: a live category may take it, and "Terugzetten" into a taken name offers "Samenvoegen" or "Andere naam". It pauses other people's rules and budgets too and sends no notice. Archived rows offer only "Terugzetten".
- **Order** (0.9.2-8): Volgorde moves a category up or down among its live siblings (`sort_order`), for everyone; the pickers follow the tree order, reports sort by amount.
- **Notice** (0.9.2-9): a merge or a delete tells every other user on Start (names only, no count; the actor is named only to someone who shares an account with them, else "Iemand"), see [notification](notification.md). Archive, move, copy, rename and order tell nobody.
- **The category's page** (0.9.2-12): this month, the average (the capped one of Overzicht, so with the spike note), the transactions, the budget per group (Persoonlijk, Gedeeld; a subcategory has none of its own), its rules with their global priority and how often they applied, "Nieuwe regel" on that category, its subcategories and its latest transactions ([categorieen](../screens/categorieen.md), [categorisation-rule](categorisation-rule.md)).
- **Counts** cover the viewer's own transactions only, directly in the category. A split transaction counts once under each category it has a part in ([transaction](transaction.md)).
- Types: income, expense. Internal transfers are recognised ([internal-transfer](internal-transfer.md)) and may still carry a category (decision 10 Nov 2026). Sums leave transfers out at query time, never by category.
- Imported (Bilance) categories are mapped onto the default set, saved per source ([import](import.md), phase 0.5-3).

## Saving categories (planned, plan 0.8-0a, user request 17 Nov 2026)
- A **top category of type expense** can be marked "Telt als gespaard" (`categories.saving`), in Categorieën en regels. Its subcategories inherit it; income categories cannot carry it; moving a top category under another one drops its own flag. A shared setting, like the colour.
- What is booked in it counts as **Gespaard** (net) on Overzicht and Start instead of as an expense, also when Saldo does not recognise the transfer (savings at another bank, a savings account without IBAN, imported rows). An internal transfer inside the selection stays left out. Rule and precedence: [0.8-0a](../../plan/v0.8-planning/00-saving-categories.md) and [internal-transfer](internal-transfer.md).
- Planning: a saving category has no budget and is not variable spending; recurring items in it are of kind "saving".

## Colours
Each top category has a pastel. Text on a pastel is always `--onPastel`.

| Category | Token | Light | Dark |
|---|---|---|---|
| Wonen | `--c1` | #BFE0FF | #7DBDF0 |
| Boodschappen | `--c2` | #FFD59E | #F2B35E |
| Vrije tijd | `--c3` | #FFC6DC | #F08FB7 |
| Vervoer | `--c4` | #D8CCFF | #AE9BF7 |
| Abonnementen | `--c5` | #FFE58A | #E8CB55 |
| Overig | `--c6` | #E2E8E4 | #3A4741 (text `--text`) |

Income (Salaris, Terugbetaling, Bijdrage) and "Gespaard" (transfer to savings) use the green soft tint (`--soft` / `--greenText`). Choosing a category (the transaction detail and its split parts, the recurring item sheet, "Budget toevoegen") goes through one **category field and drawer** (0.9.2-5): a field with the current category and a suggestion pill, a drawer on the phone and a popover on desktop, search, "Voorgesteld en recent" (the suggestion, then the last picks of this device, at most 4, ids only in `localStorage`), and one tab per main category with its subcategories as tiles; archived categories are never offered. The rule editor, the delete and merge dialogs, the import mapping and the Transacties filter keep their own selects or panels; of those only the Transacties filter still lists archived categories (history points at them), and the rule editor the rule's current one ("Vervoer (gearchiveerd)"); the full tree is in the category filter and in Categorieën en regels.

## In the design
- Chip: 14/600, padding 7×12, radius 999.
- Spending card on Start: a stacked 12 px bar of category shares, then rows with dot, name, share % and amount.

## Demo spending November (Alles, € 1.852,37)
Wonen € 1.150,00 · Boodschappen € 412,80 · Vrije tijd € 138,20 · Vervoer € 96,40 · Abonnementen € 54,97. Persoonlijk € 1.251,59, Gedeeld € 600,78.
