"""
Declarative base for the SQLAlchemy models.

The engine and session factory live in app/db/session.py.
"""

from sqlalchemy.orm import declarative_base

Base = declarative_base()
