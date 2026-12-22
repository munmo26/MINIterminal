from datetime import date

from src.fetch_ownership_sec import extract_stubs_from_block, parse_ownership_xml


def test_extract_stubs_filters_only_issuer_005_xml_filings():
    block = {
        "form": ["SCHEDULE 13G", "SCHEDULE 13G/A", "SCHEDULE 13D", "10-K", "SCHEDULE 13G"],
        "filingDate": ["2026-04-29", "2026-12-09", "2026-10-29", "2026-11-01", "2026-05-01"],
        "accessionNumber": [
            "0002100119-26-000139",
            "0002012383-26-004007",
            "0000950157-26-000111",
            "0000320193-26-000099",
            "0000102909-26-000999",
        ],
        "primaryDocument": [
            "xslSCHEDULE_13G_X02/primary_doc.xml",
            "xslSCHEDULE_13G_X02/primary_doc.xml",  # Outbound BLK filing (empty fileNumber -> reject!)
            "xslSCHEDULE_13D_X02/primary_doc.xml",
            "aapl-20260926.htm",
            "legacy_statement.htm",                 # Non-XML -> reject!
        ],
        "fileNumber": ["005-33632", "", "005-33632", "001-36743", "005-33632"],
    }

    stubs, _ = extract_stubs_from_block("0000320193", block, date(2024, 12, 18))
    accs = [s["accession_number"] for s in stubs]
    assert accs == ["0002100119-26-000139", "0000950157-26-000111"]
    assert stubs[0]["raw_xml_name"] == "primary_doc.xml"


def test_parse_13g_xml_and_reject_mismatched_issuer_cik():
    xml_13g = b"""<?xml version="1.0" encoding="UTF-8"?>
    <edgarSubmission xmlns="http://www.sec.gov/edgar/schedule13g">
      <headerData>
        <submissionType>SCHEDULE 13G</submissionType>
        <filerInfo><filer><filerCredentials><cik>0002100119</cik></filerCredentials></filer></filerInfo>
      </headerData>
      <formData>
        <coverPageHeader>
          <securitiesClassTitle>Common Stock</securitiesClassTitle>
          <eventDateRequiresFilingThisStatement>03/31/2026</eventDateRequiresFilingThisStatement>
          <issuerInfo>
            <issuerCik>0000320193</issuerCik>
            <issuerName>Apple Inc</issuerName>
          </issuerInfo>
          <designateRulesPursuantThisScheduleFiled>
            <designateRulePursuantThisScheduleFiled>Rule 13d-1(b)</designateRulePursuantThisScheduleFiled>
          </designateRulesPursuantThisScheduleFiled>
        </coverPageHeader>
        <coverPageHeaderReportingPersonDetails>
          <reportingPersonName>Vanguard Capital Management</reportingPersonName>
          <citizenshipOrOrganization>PA</citizenshipOrOrganization>
          <reportingPersonBeneficiallyOwnedNumberOfShares>
            <soleVotingPower>145321305</soleVotingPower>
            <sharedVotingPower>0</sharedVotingPower>
            <soleDispositivePower>1099168953</soleDispositivePower>
            <sharedDispositivePower>0</sharedDispositivePower>
          </reportingPersonBeneficiallyOwnedNumberOfShares>
          <reportingPersonBeneficiallyOwnedAggregateNumberOfShares>1099168953</reportingPersonBeneficiallyOwnedAggregateNumberOfShares>
          <classPercent>7.48</classPercent>
          <typeOfReportingPerson>IA</typeOfReportingPerson>
        </coverPageHeaderReportingPersonDetails>
      </formData>
    </edgarSubmission>"""

    stub = {
        "accession_number": "0002100119-26-000139",
        "cik": "0000320193",
        "form": "SCHEDULE 13G",
        "filing_date": date(2026, 4, 29),
        "file_number": "005-33632",
        "primary_document": "xslSCHEDULE_13G_X02/primary_doc.xml",
    }

    # Matching issuer CIK succeeds
    rows = parse_ownership_xml("AAPL", stub, {"0000320193"}, xml_13g)
    assert len(rows) == 1
    r = rows[0]
    assert r["schedule_type"] == "13G"
    assert r["event_date"] == date(2026, 3, 31)
    assert r["reporting_person_name"] == "Vanguard Capital Management"
    assert r["reporting_person_cik"] == "0002100119"
    assert r["percent_of_class"] == 7.48
    assert r["shares_owned"] == 1099168953.0
    assert r["sole_voting_power"] == 145321305.0

    # Mismatched issuer CIK (third-party issuer leak guard) returns []
    rejected = parse_ownership_xml("BLK", stub, {"0002012383"}, xml_13g)
    assert rejected == []


def test_parse_13d_xml_multi_reporting_person_and_item4():
    xml_13d = b"""<?xml version="1.0" encoding="UTF-8"?>
    <edgarSubmission xmlns="http://www.sec.gov/edgar/schedule13D">
      <headerData><submissionType>SCHEDULE 13D/A</submissionType></headerData>
      <formData>
        <coverPageHeader>
          <securitiesClassTitle>Common Stock</securitiesClassTitle>
          <dateOfEvent>10/28/2026</dateOfEvent>
          <issuerInfo><issuerCIK>0001283699</issuerCIK></issuerInfo>
        </coverPageHeader>
        <reportingPersons>
          <reportingPersonInfo>
            <reportingPersonCIK>0000946770</reportingPersonCIK>
            <reportingPersonName>Deutsche Telekom AG</reportingPersonName>
            <soleVotingPower>650000000</soleVotingPower>
            <sharedVotingPower>0</sharedVotingPower>
            <soleDispositivePower>650000000</soleDispositivePower>
            <sharedDispositivePower>0</sharedDispositivePower>
            <aggregateAmountOwned>650000000</aggregateAmountOwned>
            <percentOfClass>55.9</percentOfClass>
            <typeOfReportingPerson>CO</typeOfReportingPerson>
          </reportingPersonInfo>
          <reportingPersonInfo>
            <reportingPersonName>T-Mobile Global Holding GmbH</reportingPersonName>
            <aggregateAmountOwned>650000000</aggregateAmountOwned>
            <percentOfClass>55.9</percentOfClass>
            <typeOfReportingPerson>CO</typeOfReportingPerson>
          </reportingPersonInfo>
        </reportingPersons>
        <items1To7>
          <item4>
            <transactionPurpose>Strategic governance and share repurchase alignment.</transactionPurpose>
          </item4>
        </items1To7>
      </formData>
    </edgarSubmission>"""

    stub = {
        "accession_number": "0001193125-26-999999",
        "cik": "0001283699",
        "form": "SCHEDULE 13D/A",
        "filing_date": date(2026, 10, 29),
        "file_number": "005-80405",
        "primary_document": "xslSCHEDULE_13D_X02/primary_doc.xml",
    }

    rows = parse_ownership_xml("TMUS", stub, {"0001283699"}, xml_13d)
    assert len(rows) == 2
    assert rows[0]["schedule_type"] == "13D"
    assert rows[0]["is_amendment"] is True
    assert rows[0]["event_date"] == date(2026, 10, 28)
    assert rows[0]["percent_of_class"] == 55.9
    assert "Strategic governance" in (rows[0]["purpose_summary"] or "")
    assert rows[1]["reporting_person_index"] == 1
