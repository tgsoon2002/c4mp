#[test]
fn runs() {
    assert_eq!(shop_lib::total(&[1]), 1);
}

#[tokio::test]
async fn runs_async() {}
