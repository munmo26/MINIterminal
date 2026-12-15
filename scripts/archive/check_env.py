import os
from dotenv import load_dotenv
import yfinance as yf
import pandas as pd
import sqlalchemy

load_dotenv()

db_url = os.getenv("DATABASE_URL")
fmp_key = os.getenv("FMP_API_KEY")

print("yfinance:", yf.__version__)
print("pandas:", pd.__version__)
print("sqlalchemy:", sqlalchemy.__version__)
print("DATABASE_URL loaded:", bool(db_url))
print("FMP_API_KEY loaded:", bool(fmp_key))
