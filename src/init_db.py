from sqlalchemy import text

from src.db import get_engine


def init_db():
    engine = get_engine()

    ddl_statements = [
        # 1. Core tables
        """
        CREATE TABLE IF NOT EXISTS companies (
            symbol VARCHAR(10) PRIMARY KEY,
            company_name TEXT,
            sector TEXT,
            cik VARCHAR(10),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS prices (
            symbol VARCHAR(10) NOT NULL,
            date DATE NOT NULL,
            open DOUBLE PRECISION,
            high DOUBLE PRECISION,
            low DOUBLE PRECISION,
            close DOUBLE PRECISION,
            adj_close DOUBLE PRECISION,
            volume BIGINT,
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            PRIMARY KEY (symbol, date)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS fundamentals (
            symbol VARCHAR(10) NOT NULL,
            report_date DATE NOT NULL,
            filing_date DATE,
            period VARCHAR(10) NOT NULL,
            revenue DOUBLE PRECISION,
            net_income DOUBLE PRECISION,
            ebitda DOUBLE PRECISION,
            eps DOUBLE PRECISION,
            weighted_avg_shares DOUBLE PRECISION,
            total_assets DOUBLE PRECISION,
            total_liabilities DOUBLE PRECISION,
            shareholders_equity DOUBLE PRECISION,
            total_debt DOUBLE PRECISION,
            cash_and_equivalents DOUBLE PRECISION,
            operating_cash_flow DOUBLE PRECISION,
            capital_expenditure DOUBLE PRECISION,
            patched_fields TEXT[] NOT NULL DEFAULT '{}',
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            PRIMARY KEY (symbol, report_date, period)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS fundamental_ratios (
            symbol VARCHAR(10) NOT NULL,
            calc_date DATE NOT NULL,
            price DOUBLE PRECISION,
            market_cap DOUBLE PRECISION,
            pe_ratio DOUBLE PRECISION,
            pb_ratio DOUBLE PRECISION,
            roe DOUBLE PRECISION,
            ev_ebitda DOUBLE PRECISION,
            debt_to_equity DOUBLE PRECISION,
            source_report_date DATE,
            basis VARCHAR(5),
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            PRIMARY KEY (symbol, calc_date)
        );
        """,
        # 2. Additive column migrations for existing Neon tables
        "ALTER TABLE prices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS patched_fields TEXT[] NOT NULL DEFAULT '{}';",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS basis VARCHAR(5);",
        # 3. Foreign key constraints
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_prices_company') THEN
                ALTER TABLE prices
                ADD CONSTRAINT fk_prices_company
                FOREIGN KEY (symbol) REFERENCES companies(symbol) ON UPDATE CASCADE;
            END IF;
        END $$;
        """,
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fundamentals_company') THEN
                ALTER TABLE fundamentals
                ADD CONSTRAINT fk_fundamentals_company
                FOREIGN KEY (symbol) REFERENCES companies(symbol) ON UPDATE CASCADE;
            END IF;
        END $$;
        """,
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ratios_company') THEN
                ALTER TABLE fundamental_ratios
                ADD CONSTRAINT fk_ratios_company
                FOREIGN KEY (symbol) REFERENCES companies(symbol) ON UPDATE CASCADE;
            END IF;
        END $$;
        """,
        # 4. CHECK constraints
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_companies_cik') THEN
                ALTER TABLE companies
                ADD CONSTRAINT chk_companies_cik
                CHECK (cik IS NULL OR cik ~ '^[0-9]{10}$');
            END IF;
        END $$;
        """,
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_fundamentals_period') THEN
                ALTER TABLE fundamentals
                ADD CONSTRAINT chk_fundamentals_period
                CHECK (period IN ('FY', 'Q1', 'Q2', 'Q3', 'Q4'));
            END IF;
        END $$;
        """,
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ratios_basis') THEN
                ALTER TABLE fundamental_ratios
                ADD CONSTRAINT chk_ratios_basis
                CHECK (basis IS NULL OR basis IN ('TTM', 'FY'));
            END IF;
        END $$;
        """,
        # 5. Secondary indexes for cross-sectional and PIT queries
        "CREATE INDEX IF NOT EXISTS idx_prices_date ON prices (date);",
        "CREATE INDEX IF NOT EXISTS idx_ratios_calc_date ON fundamental_ratios (calc_date);",
        "CREATE INDEX IF NOT EXISTS idx_ratios_source_rd ON fundamental_ratios (symbol, source_report_date);",
        "CREATE INDEX IF NOT EXISTS idx_fundamentals_period_rd ON fundamentals (period, report_date);",
        "CREATE INDEX IF NOT EXISTS idx_fundamentals_filing_dt ON fundamentals (symbol, filing_date);",
    ]

    with engine.begin() as conn:
        for stmt in ddl_statements:
            conn.execute(text(stmt))

        constraints = conn.execute(
            text(
                """
                SELECT conname, contype
                FROM pg_constraint
                WHERE conrelid IN (
                    'companies'::regclass,
                    'prices'::regclass,
                    'fundamentals'::regclass,
                    'fundamental_ratios'::regclass
                )
                  AND contype IN ('f', 'c')
                ORDER BY contype, conname;
                """
            )
        ).fetchall()

        indexes = conn.execute(
            text(
                """
                SELECT tablename, indexname
                FROM pg_indexes
                WHERE schemaname = 'public'
                  AND tablename IN ('companies', 'prices', 'fundamentals', 'fundamental_ratios')
                ORDER BY tablename, indexname;
                """
            )
        ).fetchall()

    print("Schema migration complete.")
    print("FK & CHECK constraints:", [(r.conname, r.contype) for r in constraints])
    print("Indexes:", [(r.tablename, r.indexname) for r in indexes])


if __name__ == "__main__":
    init_db()