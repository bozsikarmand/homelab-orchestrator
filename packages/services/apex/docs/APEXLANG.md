# APEXlang Útmutató — Oracle APEX 26.1

> Az APEXlang az Oracle APEX 26.1-ben bevezetett **deklaratív, szöveges specifikációs nyelv**, amellyel teljes APEX alkalmazásokat lehet leírni `.apx` fájlokban. Ideális AI-asszisztált fejlesztéshez, verziókezeléshez és CI/CD integrációhoz.

---

## 1. Projektstruktúra

Egy APEXlang alkalmazás egy mappastruktúraként exportálható/importálható:

```
my-app/
├── application.apx
├── page_groups.apx
├── pages/
│   ├── p00001-dashboard.apx
│   ├── p00002-customers.apx
│   └── p00003-customer-details.apx
├── shared_components/
│   ├── lists.apx
│   ├── lovs.apx
│   ├── breadcrumbs.apx
│   ├── authentications.apx
│   ├── authorizations.apx
│   ├── themes/
│   │   └── universal-theme/
│   │       ├── theme.apx
│   │       └── template-option-groups.apx
│   └── ...
├── supporting_objects/
│   ├── install-scripts/
│   │   └── setup.sql
│   ├── deinstall-script.sql
│   └── substitutions.apx
├── deployments/
│   └── default.json
└── .apex/
    └── apexlang.json
```

| Fájl/mappa                 | Szerep                                                                   |
| -------------------------- | ------------------------------------------------------------------------ |
| `application.apx`          | Alkalmazás-szintű beállítások (név, verzió, auth, téma, globális JS/CSS) |
| `pages/*.apx`              | Egy-egy oldal definíciója                                                |
| `shared_components/`       | LOV-ok, listák, breadcrumb, témák, stb.                                  |
| `deployments/default.json` | Deploy konfiguráció (app ID, workspace, parsing schema)                  |
| `.apex/apexlang.json`      | APEXlang metaadatok (verzió)                                             |

---

## 2. Alapvető szintaxis

### 2.1 Az `application.apx`

```apexlang
app MY-APP (
    name: Ügyfélkezelő
    version: 1.0.0
    alias: ugyfelkezelo

    authentication {
        scheme: @oracle-apex-accounts
        publicUser: APEX_PUBLIC_USER
    }

    navigation {
        homeUrl: f?p=&APP_ID.:1:&SESSION.
    }

    userInterface {
        currentTheme: @universal-theme
    }
)
```

### 2.2 Oldal (`page`)

```apexlang
page 1 (
    name: Dashboard
    alias: DASHBOARD
    title: &APPLICATION_TITLE. - Dashboard

    appearance {
        pageTemplate: @/standard
    }
)
```

### 2.3 Régió (`region`)

````apexlang
region sales-chart (
    name: Értékesítési diagram
    type: chart

    source {
        location: localDatabase
        type: sqlQuery
        sqlQuery:
            ```sql
            select month, sum(amount) as total
            from sales
            group by month
            order by month
            ```
    }
)
````

### 2.4 Oldal-elem (`pageItem`)

```apexlang
pageItem P1_SEARCH (
    name: Keresés
    type: textField

    appearance {
        label: Keresés ügyfél név alapján
    }

    source {
        type: null
    }
)
```

### 2.5 Gomb (`button`)

```apexlang
button create-customer (
    name: Új ügyfél
    action: redirectToPage
    link: f?p=&APP_ID.:2:&SESSION.::NO:::

    appearance {
        buttonTemplate: @/text-with-icon
        templateOptions: [#DEFAULT#, t-Button--primary]
    }
)
```

### 2.6 Folyamat (`process`)

````apexlang
process save-customer (
    name: Mentés
    type: plSql
    plSql:
        ```plsql
        begin
            if :P2_CUSTOMER_ID is null then
                insert into customers (name, email)
                values (:P2_NAME, :P2_EMAIL)
                returning id into :P2_CUSTOMER_ID;
            else
                update customers
                set name = :P2_NAME, email = :P2_EMAIL
                where id = :P2_CUSTOMER_ID;
            end if;
        end;
        ```

    execution {
        sequence: 1
        point: afterSubmit
    }
)
````

### 2.7 Dinamikus művelet (`dynamicAction`)

```apexlang
dynamicAction refresh-report (
    name: Riport frissítése
    event: change
    selectionType: item
    affectedElements: @P1_SEARCH

    action refresh-region (
        action: refresh
        affectedElements: @customer-report
    )
)
```

### 2.8 Ágazás (`branch`)

```apexlang
branch go-to-dashboard (
    name: Vissza a főoldalra
    target: f?p=&APP_ID.:1:&SESSION.::NO:::

    execution {
        sequence: 1
        point: afterProcessing
        whenButtonPressed: @cancel
    }
)
```

---

## 3. Referenciák (`@` és `@/`)

| Prefix | Jelentés                                                   | Példa                      |
| ------ | ---------------------------------------------------------- | -------------------------- |
| `@`    | Hivatkozás egy másik komponensre azonosító alapján         | `@employee`, `@dept-dname` |
| `@/`   | Globális oldal (Global Page) vagy Universal Theme template | `@/standard`, `@/drawer`   |

```apexlang
-- Régió hivatkozása ugyanazon az oldalon
layout.region: @employee

-- Shared component LOV hivatkozása
lov: @dept-dname

-- Universal Theme template
pageTemplate: @/blank-with-attributes
buttonTemplate: @/text-with-icon
```

---

## 4. Shared Components

### 4.1 LOV (List of Values)

````apexlang
-- SQL alapú
lov dept-dname (
    name: DEPARTMENT_NAME
    source {
        location: localDatabase
        type: sqlQuery
        sqlQuery:
            ```sql
            select dname as display, deptno as return
            from dept
            order by 1
            ```
    }
)

-- Statikus értékek
lov status-lov (
    name: STATUS
    source {
        location: staticValues
    }

    entry active (
        sequence: 1
        display: Aktív
        return: ACTIVE
    )

    entry inactive (
        sequence: 2
        display: Inaktív
        return: INACTIVE
    )
)
````

### 4.2 Lista (`list`)

```apexlang
list navigation-menu (
    name: Főmenü

    entry home (
        sequence: 1
        label: Főoldal
        target: f?p=&APP_ID.:1:&SESSION.::NO:::
        icon: fa-home
    )

    entry customers (
        sequence: 2
        label: Ügyfelek
        target: f?p=&APP_ID.:2:&SESSION.::NO:::
        icon: fa-users
    )
)
```

---

## 5. SQL és PL/SQL beágyazás

Többsoros kód (SQL, PL/SQL, JavaScript, HTML, CSS) fenced block-ként írható három backtickkel:

````apexlang
sqlQuery:
    ```sql
    select * from customers
    where upper(name) like '%' || upper(:P1_SEARCH) || '%'
    ```

plSql:
    ```plsql
    begin
        my_pkg.do_something(p_id => :P1_ID);
    end;
    ```

javaScript:
    ```javascript
    apex.message.showPageSuccess('Sikeres mentés!');
    ```
````

---

## 6. Deployment konfiguráció (`deployments/default.json`)

```json
{
  "app": {
    "id": 100,
    "name": "Ügyfélkezelő",
    "alias": "ugyfelkezelo",
    "databaseSession": {
      "parsingSchema": "UGYFEL_APP"
    },
    "availability": {
      "buildStatus": "runAndBuild"
    }
  },
  "workspace": {
    "name": "INTERNAL"
  }
}
```

---

## 7. SQLcl parancsok APEXlanghez

> A SQLcl 26.1.2+ szükséges. A telepítés az `install-sqlcl.sh` scripttel automatikusan megtörténik APEX 26.1 választása esetén.

> ⚠️ **Fontos — ORA-17012 workaround**: Ha az `ORACLE_HOME` környezeti változó be van állítva (pl. `/etc/profile.d/oracle.sh` betöltése után), az SQLcl az **OCI (Type 2) drivert** választja, és az `apex validate` / `apex import` parancsok `ORA-17012: Parameter type conflict: sqlType=2` hibát dobhatnak. A megoldás: futtatás előtt töröld az `ORACLE_HOME`-ot, vagy használd expliciten a Thin drivert.
>
> ```bash
> # OCI driver elkerülése — unset ORACLE_HOME
> unset ORACLE_HOME
> sql user/pass@database
>
> # Vagy explicit Thin driver URL
> sql 'user/pass@jdbc:oracle:thin:@//host:1521/PDB'
> ```

### 7.1 Exportálás APEXlang formátumba

```bash
unset ORACLE_HOME
sql user/pass@database

-- Teljes app export
apex export -app 100 -type APEXlang

-- Egy oldal export
apex export -app 100 -page 1 -type APEXlang
```

### 7.2 Importálás APEXlangból

```bash
unset ORACLE_HOME
sql user/pass@database

-- App import (a parsing schema-nak REST-enabled kell lennie)
apex import -input ./my-app -deployment default
```

### 7.3 Validálás

```bash
unset ORACLE_HOME
apex validate -input ./my-app -deployment default
```

### 7.4 AI skillek szinkronizálása

```bash
sql /nolog
skills sync
exit
```

---

## 8. Teljes példa: Ügyfél-lista oldal

**`pages/p00002-customers.apx`**

````apexlang
page 2 (
    name: Ügyfelek
    alias: CUSTOMERS
    title: &APPLICATION_TITLE. - Ügyfelek

    appearance {
        pageTemplate: @/standard
    }

    region customer-report (
        name: Ügyfél lista
        type: interactiveReport

        source {
            location: localDatabase
            type: sqlQuery
            sqlQuery:
                ```sql
                select id,
                       name,
                       email,
                       created_at
                from customers
                where (:P2_SEARCH is null
                       or upper(name) like '%' || upper(:P2_SEARCH) || '%')
                order by created_at desc
                ```
        }
    )

    pageItem P2_SEARCH (
        name: Keresés
        type: textField

        appearance {
            label: Keresés név alapján
            placeholder: Írjon be egy nevet...
        }

        layout {
            region: @customer-report
            sequence: 1
            position: region_body
        }
    )

    button create-customer (
        name: Új ügyfél
        action: redirectToPage
        link: f?p=&APP_ID.:3:&SESSION.::NO:::

        appearance {
            buttonTemplate: @/text-with-icon
            templateOptions: [#DEFAULT#, t-Button--primary]
        }

        layout {
            region: @customer-report
            sequence: 1
            position: region_buttons
        }
    )

    dynamicAction filter-report (
        name: Szűrés
        event: change
        selectionType: item
        affectedElements: @P2_SEARCH

        action refresh (
            action: refresh
            affectedElements: @customer-report
        )
    )
)
````

---

## 9. Munkafolyamat: Specifikáció → APEX App

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Részletes     │────▶│   APEXlang       │────▶│   SQLcl         │
│   specifikáció  │     │   .apx fájlok    │     │   apex import   │
│   (szöveges)    │     │   generálása     │     │                 │
└─────────────────┘     └──────────────────┘     └─────────────────┘
                                                           │
                                                           ▼
                                                 ┌─────────────────┐
                                                 │   Oracle APEX   │
                                                 │   26.1 adatbázis│
                                                 └─────────────────┘
```

### 9.1 A specifikáció tartalmazzon:

- **Entitások** (táblák, oszlopok, kapcsolatok)
- **Oldalak** (lista, űrlap, dashboard, modal)
- **Navigáció** (menü szerkezet)
- **Üzleti logika** (validációk, folyamatok, triggerek)
- **Megjelenés** (témaválasztás, színek, elrendezés)
- **Jogosultságok** (ki mit láthat/módosíthat)

### 9.2 Generálási szabályok

- Minden komponensnek **egyedi `staticId`** kell (APEX 26.1 követelmény)
- SQL lekérdezések használjanak bind változókat (`:P1_NAME`)
- PL/SQL folyamatok legyenek `begin ... end;` blokkokban
- A `@/` prefix a Universal Theme template-ekre van fenntartva
- A `deployments/default.json`-ben állítsd be a parsing schema-t

---

## 10. Fontos megjegyzések

1. **Verziókövetés**: Az APEXlang fájlok sima szöveges fájlok, így tökéletesen verziókezelhetők Git-ben. A diff-ek értelmezhetőek és review-zhatóak.

2. **CI/CD**: A `apex validate` és `apex import` parancsokat be lehet építeni GitLab CI/GitHub Actions pipeline-ba.

3. **Visszafelé kompatibilitás**: Az APEXlang **csak APEX 26.1+** verzióban támogatott. Korábbi verziókhoz továbbra is a hagyományos SQL export (`wwv_flow_imp`) szükséges.

4. **AI skillek**: A `skills sync` parancs letölti az Oracle hivatalos APEXlang prompt-sablonjait, amelyek segítenek az AI agenteknek (Claude, Codex) pontosabb APEXlang kódot generálni.

5. **REST-enabled schema**: APEXlang importáláskor a workspace parsing schema-jának REST-enablednek kell lennie. Ha nem az, az APEX felkínálja a REST engedélyezését az import varázslóban.

---

_Utoljára frissítve: 2026-05-17_
