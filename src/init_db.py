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
            cost_of_revenue DOUBLE PRECISION,
            gross_profit DOUBLE PRECISION,
            operating_income DOUBLE PRECISION,
            pretax_income DOUBLE PRECISION,
            income_tax_expense DOUBLE PRECISION,
            interest_expense DOUBLE PRECISION,
            depreciation_amortization DOUBLE PRECISION,
            sga_expense DOUBLE PRECISION,
            rd_expense DOUBLE PRECISION,
            net_income DOUBLE PRECISION,
            ebitda DOUBLE PRECISION,
            eps DOUBLE PRECISION,
            weighted_avg_shares DOUBLE PRECISION,
            total_assets DOUBLE PRECISION,
            current_assets DOUBLE PRECISION,
            total_liabilities DOUBLE PRECISION,
            current_liabilities DOUBLE PRECISION,
            shareholders_equity DOUBLE PRECISION,
            total_debt DOUBLE PRECISION,
            cash_and_equivalents DOUBLE PRECISION,
            short_term_investments DOUBLE PRECISION,
            accounts_receivable DOUBLE PRECISION,
            inventory DOUBLE PRECISION,
            net_ppe DOUBLE PRECISION,
            operating_cash_flow DOUBLE PRECISION,
            capital_expenditure DOUBLE PRECISION,
            common_dividends DOUBLE PRECISION,
            preferred_dividends DOUBLE PRECISION,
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
            ev_ebit DOUBLE PRECISION,
            ev_revenue DOUBLE PRECISION,
            p_fcf DOUBLE PRECISION,
            fcf_yield DOUBLE PRECISION,
            debt_to_equity DOUBLE PRECISION,
            source_report_date DATE,
            basis VARCHAR(5),
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            PRIMARY KEY (symbol, calc_date)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS fundamental_metrics (
            symbol VARCHAR(10) NOT NULL REFERENCES companies(symbol) ON UPDATE CASCADE,
            report_date DATE NOT NULL,
            filing_date DATE NOT NULL,
            period VARCHAR(5) NOT NULL CHECK (period IN ('FY', 'Q1', 'Q2', 'Q3', 'Q4')),
            basis VARCHAR(5) NOT NULL CHECK (basis IN ('TTM', 'FY')),
            net_profit_margin DOUBLE PRECISION,
            gross_margin DOUBLE PRECISION,
            operating_margin DOUBLE PRECISION,
            pretax_margin DOUBLE PRECISION,
            sga_margin DOUBLE PRECISION,
            rd_margin DOUBLE PRECISION,
            roa DOUBLE PRECISION,
            operating_roa DOUBLE PRECISION,
            roe_avg DOUBLE PRECISION,
            roce_common DOUBLE PRECISION,
            roic_pretax DOUBLE PRECISION,
            roic DOUBLE PRECISION,
            roce DOUBLE PRECISION,
            tax_burden DOUBLE PRECISION,
            interest_burden DOUBLE PRECISION,
            debt_to_assets DOUBLE PRECISION,
            debt_to_capital DOUBLE PRECISION,
            equity_ratio DOUBLE PRECISION,
            financial_leverage DOUBLE PRECISION,
            current_ratio DOUBLE PRECISION,
            quick_ratio DOUBLE PRECISION,
            cash_ratio DOUBLE PRECISION,
            ocf_ratio DOUBLE PRECISION,
            interest_coverage DOUBLE PRECISION,
            asset_turnover DOUBLE PRECISION,
            cash_turnover DOUBLE PRECISION,
            receivables_turnover DOUBLE PRECISION,
            dso DOUBLE PRECISION,
            inventory_turnover DOUBLE PRECISION,
            doh DOUBLE PRECISION,
            working_capital_turnover DOUBLE PRECISION,
            fixed_asset_turnover DOUBLE PRECISION,
            bvps DOUBLE PRECISION,
            fcf_ttm DOUBLE PRECISION,
            fcff_ttm DOUBLE PRECISION,
            fcf_margin DOUBLE PRECISION,
            capex_to_ocf DOUBLE PRECISION,
            dividend_payout_ratio DOUBLE PRECISION,
            retention_rate DOUBLE PRECISION,
            sustainable_growth_rate DOUBLE PRECISION,
            updated_at TIMESTAMPTZ DEFAULT NOW(),
            PRIMARY KEY (symbol, report_date)
        );
        """,
        # 2. Additive column migrations for existing Neon tables
        "ALTER TABLE prices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS patched_fields TEXT[] NOT NULL DEFAULT '{}';",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS cost_of_revenue DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS gross_profit DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS operating_income DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS pretax_income DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS income_tax_expense DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS interest_expense DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS depreciation_amortization DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS sga_expense DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS rd_expense DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS current_assets DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS current_liabilities DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS short_term_investments DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS accounts_receivable DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS inventory DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS net_ppe DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS common_dividends DOUBLE PRECISION;",
        "ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS preferred_dividends DOUBLE PRECISION;",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS basis VARCHAR(5);",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS ev_ebit DOUBLE PRECISION;",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS ev_revenue DOUBLE PRECISION;",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS p_fcf DOUBLE PRECISION;",
        "ALTER TABLE fundamental_ratios ADD COLUMN IF NOT EXISTS fcf_yield DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS gross_margin DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS operating_margin DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS pretax_margin DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS sga_margin DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS rd_margin DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS operating_roa DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS roce_common DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS roic_pretax DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS roic DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS roce DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS tax_burden DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS interest_burden DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS current_ratio DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS quick_ratio DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS cash_ratio DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS ocf_ratio DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS interest_coverage DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS receivables_turnover DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS dso DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS inventory_turnover DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS doh DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS working_capital_turnover DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS fixed_asset_turnover DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS fcff_ttm DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS dividend_payout_ratio DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS retention_rate DOUBLE PRECISION;",
        "ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS sustainable_growth_rate DOUBLE PRECISION;",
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
        # 5. Secondary indexes
        "CREATE INDEX IF NOT EXISTS idx_prices_date ON prices (date);",
        "CREATE INDEX IF NOT EXISTS idx_ratios_calc_date ON fundamental_ratios (calc_date);",
        "CREATE INDEX IF NOT EXISTS idx_ratios_source_rd ON fundamental_ratios (symbol, source_report_date);",
        "CREATE INDEX IF NOT EXISTS idx_fundamentals_period_rd ON fundamentals (period, report_date);",
        "CREATE INDEX IF NOT EXISTS idx_fundamentals_filing_dt ON fundamentals (symbol, filing_date);",
        "CREATE INDEX IF NOT EXISTS idx_metrics_filing_dt ON fundamental_metrics (symbol, filing_date);",
        "CREATE INDEX IF NOT EXISTS idx_metrics_report_dt ON fundamental_metrics (report_date);",
        # 6. Read-only role permissions
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON TABLE companies, prices, fundamentals, fundamental_ratios, fundamental_metrics TO web_readonly;
            END IF;
        END $$;
        """,
        """
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS retained_earnings DOUBLE PRECISION;
        """,
        """
        ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS piotroski_f_score INT;
        """,
        """
        ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS altman_z_score DOUBLE PRECISION;
        """,
        """
        ALTER TABLE fundamental_metrics ADD COLUMN IF NOT EXISTS beneish_m_score DOUBLE PRECISION;
        """,
        """
        CREATE TABLE IF NOT EXISTS company_segments (
            symbol TEXT NOT NULL REFERENCES companies(symbol) ON DELETE CASCADE,
            report_date DATE NOT NULL,
            filing_date DATE NOT NULL,
            fiscal_year INT NOT NULL,
            dimension_type TEXT NOT NULL CHECK (dimension_type IN ('operating_segment', 'product', 'geography')),
            member_key TEXT NOT NULL,
            segment_name TEXT NOT NULL,
            revenue DOUBLE PRECISION,
            profit DOUBLE PRECISION,
            profit_metric TEXT,
            revenue_tag TEXT,
            is_reconciling BOOLEAN NOT NULL DEFAULT FALSE,
            reconciled BOOLEAN NOT NULL DEFAULT FALSE,
            recon_diff_pct DOUBLE PRECISION,
            source_accession TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (symbol, report_date, dimension_type, member_key)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_company_segments_sym_dim_date
            ON company_segments (symbol, dimension_type, report_date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON company_segments TO web_readonly;
            END IF;
        END $$;
        """,
        """
        CREATE TABLE IF NOT EXISTS macro_rates (
            series_id TEXT NOT NULL,
            obs_date DATE NOT NULL,
            value DOUBLE PRECISION NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (series_id, obs_date)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_macro_rates_series_date
            ON macro_rates (series_id, obs_date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON macro_rates TO web_readonly;
            END IF;
        END $$;
        """,
        """
        CREATE TABLE IF NOT EXISTS company_filings (
            symbol TEXT NOT NULL REFERENCES companies(symbol) ON DELETE CASCADE,
            accession_number TEXT NOT NULL,
            cik TEXT NOT NULL,
            form TEXT NOT NULL,
            filing_date DATE NOT NULL,
            report_date DATE,
            acceptance_datetime TIMESTAMPTZ,
            items TEXT[] NOT NULL DEFAULT '{}',
            primary_document TEXT,
            primary_doc_description TEXT,
            is_xbrl BOOLEAN NOT NULL DEFAULT FALSE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (symbol, accession_number)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_company_filings_sym_date
            ON company_filings (symbol, filing_date DESC);
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_company_filings_sym_form_date
            ON company_filings (symbol, form, filing_date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON company_filings TO web_readonly;
            END IF;
        END $$;
        """,
        """
        CREATE TABLE IF NOT EXISTS insider_transactions (
            symbol TEXT NOT NULL REFERENCES companies(symbol) ON DELETE CASCADE,
            accession_number TEXT NOT NULL,
            transaction_index INTEGER NOT NULL,
            cik TEXT NOT NULL,
            form TEXT NOT NULL,
            filing_date DATE NOT NULL,
            transaction_date DATE,
            insider_name TEXT NOT NULL,
            insider_cik TEXT,
            insider_title TEXT,
            is_director BOOLEAN NOT NULL DEFAULT FALSE,
            is_officer BOOLEAN NOT NULL DEFAULT FALSE,
            is_ten_percent_owner BOOLEAN NOT NULL DEFAULT FALSE,
            security_title TEXT,
            transaction_code TEXT NOT NULL,
            acquired_disposed TEXT,
            shares DOUBLE PRECISION,
            price_per_share DOUBLE PRECISION,
            transaction_value DOUBLE PRECISION,
            shares_after DOUBLE PRECISION,
            ownership_type TEXT,
            is_10b5_1 BOOLEAN NOT NULL DEFAULT FALSE,
            is_10b5_1_source TEXT,
            primary_document TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (symbol, accession_number, transaction_index)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_insider_tx_sym_date
            ON insider_transactions (symbol, filing_date DESC, transaction_date DESC);
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_insider_tx_sym_code_date
            ON insider_transactions (symbol, transaction_code, filing_date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON insider_transactions TO web_readonly;
            END IF;
        END $$;
        """,
        """
        ALTER TABLE companies
            ADD COLUMN IF NOT EXISTS insiders_synced_date DATE;
        """,
        """
        CREATE TABLE IF NOT EXISTS benchmark_prices (
            symbol TEXT NOT NULL,
            date DATE NOT NULL,
            open DOUBLE PRECISION,
            high DOUBLE PRECISION,
            low DOUBLE PRECISION,
            close DOUBLE PRECISION NOT NULL,
            adj_close DOUBLE PRECISION NOT NULL,
            volume BIGINT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (symbol, date)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_benchmark_prices_sym_date
            ON benchmark_prices (symbol, date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON benchmark_prices TO web_readonly;
            END IF;
        END $$;
        """,
        """
        CREATE TABLE IF NOT EXISTS beneficial_ownership (
            symbol TEXT NOT NULL REFERENCES companies(symbol) ON DELETE CASCADE,
            accession_number TEXT NOT NULL,
            reporting_person_index SMALLINT NOT NULL,
            cik TEXT NOT NULL,
            form TEXT NOT NULL,
            schedule_type TEXT NOT NULL CHECK (schedule_type IN ('13D', '13G')),
            is_amendment BOOLEAN NOT NULL DEFAULT FALSE,
            filing_date DATE NOT NULL,
            event_date DATE,
            file_number TEXT,
            securities_class TEXT,
            rule_designation TEXT,
            reporting_person_name TEXT NOT NULL,
            reporting_person_cik TEXT,
            reporting_person_types TEXT,
            citizenship TEXT,
            shares_owned DOUBLE PRECISION,
            percent_of_class DOUBLE PRECISION,
            sole_voting_power DOUBLE PRECISION,
            shared_voting_power DOUBLE PRECISION,
            sole_dispositive_power DOUBLE PRECISION,
            shared_dispositive_power DOUBLE PRECISION,
            purpose_summary TEXT,
            primary_document TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (symbol, accession_number, reporting_person_index)
        );
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_beneficial_ownership_sym_date
            ON beneficial_ownership (symbol, filing_date DESC, event_date DESC);
        """,
        """
        CREATE INDEX IF NOT EXISTS idx_beneficial_ownership_sym_type_date
            ON beneficial_ownership (symbol, schedule_type, filing_date DESC);
        """,
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
                GRANT SELECT ON beneficial_ownership TO web_readonly;
            END IF;
        END $$;
        """,
        """
        ALTER TABLE companies
            ADD COLUMN IF NOT EXISTS ownership_synced_date DATE;
        """,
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
                    'fundamental_ratios'::regclass,
                    'fundamental_metrics'::regclass,
                    'company_segments'::regclass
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
                  AND tablename IN ('companies', 'prices', 'fundamentals', 'fundamental_ratios', 'fundamental_metrics', 'company_segments', 'macro_rates', 'company_filings', 'insider_transactions', 'benchmark_prices')
                ORDER BY tablename, indexname;
                """
            )
        ).fetchall()

    print("Database schema initialized successfully.")
    print(f"Constraints ({len(constraints)}): {[f'{r.conname}({r.contype})' for r in constraints]}")
    print(f"Indexes ({len(indexes)}): {[f'{r.tablename}.{r.indexname}' for r in indexes]}")


if __name__ == "__main__":
    init_db()